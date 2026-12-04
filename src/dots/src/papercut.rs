//! Machine-local structured friction ("papercut") capture for skills and tools.
//!
//! Stores append-only JSONL events in `$XDG_STATE_HOME/dots/papercuts.jsonl`
//! (default `~/.local/state/dots/papercuts.jsonl`) so concurrent sessions and
//! workers can append safely without a lock.
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{Context as _, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

use crate::agent;
use crate::command::PapercutCommand;
use crate::xdg;

const STORE_REL_PATH: &str = "dots/papercuts.jsonl";

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Event {
    Open {
        id: String,
        recorded_at: String,
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tried: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected: Option<String>,
        actual: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workaround: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fix: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        host: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
    },
    Resolve {
        id: String,
        resolved_at: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Papercut {
    pub(crate) id: String,
    pub(crate) recorded_at: String,
    pub(crate) target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) tried: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) expected: Option<String>,
    pub(crate) actual: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) workaround: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) session: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cwd: Option<String>,
    pub(crate) resolved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) resolved_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) resolve_note: Option<String>,
}

pub(crate) fn run(command: PapercutCommand, json: bool) -> Result<String> {
    let store = default_store_path()?;
    run_with_store(&store, command, json)
}

fn default_store_path() -> Result<PathBuf> {
    Ok(xdg::base("XDG_STATE_HOME", ".local/state")?.join(STORE_REL_PATH))
}

fn run_with_store(store: &Path, command: PapercutCommand, json: bool) -> Result<String> {
    match command {
        PapercutCommand::Add {
            target,
            actual,
            tried,
            expected,
            workaround,
            fix,
        } => add_papercut(
            store, &target, &actual, tried, expected, workaround, fix, json,
        ),
        PapercutCommand::List { target, all } => {
            let entries = load_entries(store)?;
            let filter_target = trim_opt(target);
            let filtered: Vec<Papercut> = entries
                .into_iter()
                .filter(|entry| all || !entry.resolved)
                .filter(|entry| {
                    filter_target
                        .as_deref()
                        .is_none_or(|want| entry.target == want)
                })
                .collect();

            if json {
                Ok(serde_json::to_string_pretty(&serde_json::json!({
                    "count": filtered.len(),
                    "papercuts": filtered,
                }))? + "\n")
            } else {
                Ok(render_list(&filtered, all))
            }
        }
        PapercutCommand::Resolve { id, note } => {
            let id = require_non_empty("id", &id)?;
            let entries = load_entries(store)?;
            let Some(existing) = entries.iter().find(|entry| entry.id == id) else {
                bail!("papercut `{id}` not found");
            };
            ensure!(!existing.resolved, "papercut `{id}` is already resolved");

            let resolved_at = now_rfc3339();
            let note = trim_opt(note);
            let event = Event::Resolve {
                id: id.clone(),
                resolved_at: resolved_at.clone(),
                note: note.clone(),
            };
            append_event(store, &event)?;

            if json {
                Ok(serde_json::to_string_pretty(&serde_json::json!({
                    "id": id,
                    "resolved": true,
                    "resolved_at": resolved_at,
                    "note": note,
                }))? + "\n")
            } else {
                Ok(format!("Resolved papercut {id}\n"))
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn add_papercut(
    store: &Path,
    target: &str,
    actual: &str,
    tried: Option<String>,
    expected: Option<String>,
    workaround: Option<String>,
    fix: Option<String>,
    json: bool,
) -> Result<String> {
    let target = require_non_empty("target", target)?;
    let actual = require_non_empty("actual", actual)?;
    let tried = trim_opt(tried);
    let expected = trim_opt(expected);
    let workaround = trim_opt(workaround);
    let fix = trim_opt(fix);

    let id = generate_id(&target, &actual);
    let recorded_at = now_rfc3339();
    let host = current_host();
    let session = agent::session();
    let cwd = std::env::current_dir()
        .ok()
        .map(|p| p.display().to_string());

    let event = Event::Open {
        id: id.clone(),
        recorded_at: recorded_at.clone(),
        target: target.clone(),
        tried: tried.clone(),
        expected: expected.clone(),
        actual: actual.clone(),
        workaround: workaround.clone(),
        fix: fix.clone(),
        host: host.clone(),
        session: session.clone(),
        cwd: cwd.clone(),
    };
    append_event(store, &event)?;

    let entry = Papercut {
        id,
        recorded_at,
        target,
        tried,
        expected,
        actual,
        workaround,
        fix,
        host,
        session,
        cwd,
        resolved: false,
        resolved_at: None,
        resolve_note: None,
    };

    if json {
        Ok(serde_json::to_string_pretty(&entry)? + "\n")
    } else {
        Ok(format!(
            "Recorded papercut {} for `{}`\n",
            entry.id, entry.target
        ))
    }
}

fn require_non_empty(field: &str, value: &str) -> Result<String> {
    let trimmed = value.trim();
    ensure!(!trimmed.is_empty(), "--{field} must not be empty");
    Ok(trimmed.to_owned())
}

fn trim_opt(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn now_rfc3339() -> String {
    let now = OffsetDateTime::now_utc();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
    )
}

fn current_host() -> Option<String> {
    std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
}

fn generate_id(target: &str, tried: &str) -> String {
    let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = u64::from(std::process::id());
    // FNV-1a 64-bit hash for a short collision-resistant local identifier.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in nanos
        .to_le_bytes()
        .into_iter()
        .chain(pid.to_le_bytes())
        .chain(seq.to_le_bytes())
        .chain(target.bytes())
        .chain(tried.bytes())
    {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("pc-{:08x}", hash & 0xffff_ffff)
}

fn append_event(store: &Path, event: &Event) -> Result<()> {
    if let Some(parent) = store.parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    }
    let mut line = serde_json::to_string(event)?;
    line.push('\n');
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(store)
        .with_context(|| format!("open {}", store.display()))?;
    file.write_all(line.as_bytes())
        .with_context(|| format!("write {}", store.display()))?;
    Ok(())
}

fn load_entries(store: &Path) -> Result<Vec<Papercut>> {
    if !store.exists() {
        return Ok(Vec::new());
    }
    let content =
        std::fs::read_to_string(store).with_context(|| format!("read {}", store.display()))?;
    let mut entries: Vec<Papercut> = Vec::new();
    let mut index_by_id: BTreeMap<String, usize> = BTreeMap::new();

    for (line_no, raw) in content.lines().enumerate() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let event: Event = serde_json::from_str(trimmed).with_context(|| {
            format!(
                "parse papercut event at {}:{}",
                store.display(),
                line_no + 1
            )
        })?;
        match event {
            Event::Open {
                id,
                recorded_at,
                target,
                tried,
                expected,
                actual,
                workaround,
                fix,
                host,
                session,
                cwd,
            } => {
                let idx = entries.len();
                index_by_id.insert(id.clone(), idx);
                entries.push(Papercut {
                    id,
                    recorded_at,
                    target,
                    tried,
                    expected,
                    actual,
                    workaround,
                    fix,
                    host,
                    session,
                    cwd,
                    resolved: false,
                    resolved_at: None,
                    resolve_note: None,
                });
            }
            Event::Resolve {
                id,
                resolved_at,
                note,
            } => {
                if let Some(&idx) = index_by_id.get(&id) {
                    entries[idx].resolved = true;
                    entries[idx].resolved_at = Some(resolved_at);
                    entries[idx].resolve_note = note;
                }
            }
        }
    }
    Ok(entries)
}

fn render_list(entries: &[Papercut], include_resolved: bool) -> String {
    if entries.is_empty() {
        return if include_resolved {
            "No papercuts recorded.\n".to_owned()
        } else {
            "No open papercuts.\n".to_owned()
        };
    }

    let mut groups: BTreeMap<&str, Vec<&Papercut>> = BTreeMap::new();
    for entry in entries {
        groups.entry(entry.target.as_str()).or_default().push(entry);
    }
    let mut sorted: Vec<(&str, Vec<&Papercut>)> = groups.into_iter().collect();
    sorted.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(b.0)));

    let mut out = String::new();
    for (target, items) in sorted {
        let _ = writeln!(out, "{target} ({}):", items.len());
        for item in items {
            let status = if item.resolved { " [resolved]" } else { "" };
            let date = item.recorded_at.get(..10).unwrap_or(&item.recorded_at);
            let _ = writeln!(out, "  {} ({date}){status}: {}", item.id, item.actual);
            if let Some(tried) = &item.tried {
                let _ = writeln!(out, "    tried: {tried}");
            }
            if let Some(fix) = &item.fix {
                let _ = writeln!(out, "    fix: {fix}");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(label: &str) -> PathBuf {
        let nanos = OffsetDateTime::now_utc().unix_timestamp_nanos();
        std::env::temp_dir().join(format!(
            "dots-papercut-{label}-{}-{nanos}.jsonl",
            std::process::id()
        ))
    }

    #[test]
    fn add_list_and_resolve_round_trip() {
        let store = temp_store("roundtrip");

        let added = run_with_store(
            &store,
            PapercutCommand::Add {
                target: "worktrees".to_owned(),
                actual: "timed out after 30s".to_owned(),
                tried: Some("wt list --format json".to_owned()),
                expected: Some("worktree list in <5s".to_owned()),
                workaround: Some("git worktree list --porcelain".to_owned()),
                fix: Some("prune stale worktrees".to_owned()),
            },
            true,
        )
        .unwrap();
        let added_json: serde_json::Value = serde_json::from_str(&added).unwrap();
        let id = added_json["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("pc-"));

        let listed = run_with_store(
            &store,
            PapercutCommand::List {
                target: None,
                all: false,
            },
            true,
        )
        .unwrap();
        let listed_json: serde_json::Value = serde_json::from_str(&listed).unwrap();
        assert_eq!(listed_json["count"], 1);
        assert_eq!(listed_json["papercuts"][0]["target"], "worktrees");

        run_with_store(
            &store,
            PapercutCommand::Resolve {
                id: id.clone(),
                note: Some("pruned 13 stale worktrees".to_owned()),
            },
            false,
        )
        .unwrap();

        let open_after = run_with_store(
            &store,
            PapercutCommand::List {
                target: None,
                all: false,
            },
            true,
        )
        .unwrap();
        let open_json: serde_json::Value = serde_json::from_str(&open_after).unwrap();
        assert_eq!(open_json["count"], 0);

        let all_after = run_with_store(
            &store,
            PapercutCommand::List {
                target: None,
                all: true,
            },
            true,
        )
        .unwrap();
        let all_json: serde_json::Value = serde_json::from_str(&all_after).unwrap();
        assert_eq!(all_json["count"], 1);
        assert_eq!(all_json["papercuts"][0]["resolved"], true);

        let _ = std::fs::remove_file(&store);
    }
}
