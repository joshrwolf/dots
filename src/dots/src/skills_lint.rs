//! Deterministic static linter for Agent Skills (`SKILL.md`).
//!
//! Checks `agentskills.io` structural invariants, relative links, cross-skill
//! description overlap, and `dots` CLI command/flag drift against the live clap
//! command tree.
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result, bail};
use clap::{Command, CommandFactory as _};
use serde::Serialize;

use crate::command::Cli;

const MAX_NAME_LEN: usize = 64;
const MAX_DESCRIPTION_LEN: usize = 1024;
const DESCRIPTION_BUDGET_WARN: usize = 500;
const MAX_BODY_LINES: usize = 500;
const OVERLAP_THRESHOLD_PCT: usize = 45;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Finding {
    pub(crate) file: String,
    pub(crate) line: usize,
    pub(crate) severity: Severity,
    pub(crate) rule: &'static str,
    pub(crate) message: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Report {
    pub(crate) skill_count: usize,
    pub(crate) errors: usize,
    pub(crate) warnings: usize,
    pub(crate) findings: Vec<Finding>,
}

pub(crate) fn run(paths: &[PathBuf], strict: bool, json: bool) -> Result<String> {
    let report = lint_paths(paths)?;
    let output = if json {
        serde_json::to_string_pretty(&report)? + "\n"
    } else {
        render_text(&report)
    };
    let failed = report.errors > 0 || (strict && report.warnings > 0);
    if failed {
        bail!("{output}");
    }
    Ok(output)
}

pub(crate) fn lint_paths(paths: &[PathBuf]) -> Result<Report> {
    let skill_dirs = discover_skills(paths)?;
    if skill_dirs.is_empty() {
        bail!("no skills found in the provided paths");
    }

    let mut cli_tree = Cli::command();
    cli_tree.build();

    let mut findings = Vec::new();
    let mut parsed_descriptions: Vec<(String, String, BTreeSet<String>)> = Vec::new();

    for dir in &skill_dirs {
        lint_skill_dir(dir, &cli_tree, &mut parsed_descriptions, &mut findings)?;
    }

    check_description_overlap(&parsed_descriptions, &mut findings);

    let errors = findings
        .iter()
        .filter(|f| f.severity == Severity::Error)
        .count();
    let warnings = findings
        .iter()
        .filter(|f| f.severity == Severity::Warning)
        .count();

    Ok(Report {
        skill_count: skill_dirs.len(),
        errors,
        warnings,
        findings,
    })
}

fn lint_skill_dir(
    dir: &Path,
    cli_tree: &Command,
    parsed_descriptions: &mut Vec<(String, String, BTreeSet<String>)>,
    findings: &mut Vec<Finding>,
) -> Result<()> {
    let skill_file = dir.join("SKILL.md");
    let display_file = skill_file.display().to_string();
    let content = std::fs::read_to_string(&skill_file)
        .with_context(|| format!("read {}", skill_file.display()))?;

    let Some(parsed) = parse_frontmatter(&content) else {
        findings.push(Finding {
            file: display_file,
            line: 1,
            severity: Severity::Error,
            rule: "frontmatter-parse",
            message: "missing or unclosed YAML frontmatter (`---`)".to_owned(),
        });
        return Ok(());
    };

    let dir_name = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default();

    check_name_field(&parsed, dir_name, &display_file, findings);
    check_description_field(
        &parsed,
        dir_name,
        &display_file,
        parsed_descriptions,
        findings,
    );

    let body_lines: Vec<&str> = parsed.body.lines().collect();
    if parsed.body.trim().is_empty() {
        findings.push(Finding {
            file: display_file.clone(),
            line: parsed.body_start_line,
            severity: Severity::Error,
            rule: "body-empty",
            message: "skill body is empty".to_owned(),
        });
    } else if body_lines.len() > MAX_BODY_LINES {
        findings.push(Finding {
            file: display_file.clone(),
            line: parsed.body_start_line,
            severity: Severity::Error,
            rule: "body-budget",
            message: format!(
                "skill body is {} lines (max {MAX_BODY_LINES}; move detail into references/)",
                body_lines.len()
            ),
        });
    }

    check_links(
        dir,
        &display_file,
        &body_lines,
        parsed.body_start_line,
        findings,
    );
    check_dots_commands(
        cli_tree,
        &display_file,
        &body_lines,
        parsed.body_start_line,
        findings,
    );
    Ok(())
}

fn check_name_field(
    parsed: &Frontmatter<'_>,
    dir_name: &str,
    display_file: &str,
    findings: &mut Vec<Finding>,
) {
    match parsed.fields.get("name") {
        Some((line, name)) if !name.trim().is_empty() => {
            let name = name.trim();
            if !is_valid_skill_name(name) {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: *line,
                    severity: Severity::Error,
                    rule: "name-format",
                    message: format!(
                        "skill name `{name}` must be 1..={MAX_NAME_LEN} lowercase alphanumeric/hyphen chars"
                    ),
                });
            }
            if !dir_name.is_empty() && name != dir_name {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: *line,
                    severity: Severity::Error,
                    rule: "name-mismatch",
                    message: format!(
                        "frontmatter name `{name}` does not match directory `{dir_name}`"
                    ),
                });
            }
        }
        _ => findings.push(Finding {
            file: display_file.to_owned(),
            line: 1,
            severity: Severity::Error,
            rule: "frontmatter-name",
            message: "frontmatter is missing required `name`".to_owned(),
        }),
    }
}

fn check_description_field(
    parsed: &Frontmatter<'_>,
    dir_name: &str,
    display_file: &str,
    parsed_descriptions: &mut Vec<(String, String, BTreeSet<String>)>,
    findings: &mut Vec<Finding>,
) {
    match parsed.fields.get("description") {
        Some((line, desc)) if !desc.trim().is_empty() => {
            let desc = desc.trim();
            let len = desc.chars().count();
            if len > MAX_DESCRIPTION_LEN {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: *line,
                    severity: Severity::Error,
                    rule: "description-length",
                    message: format!("description is {len} chars (max {MAX_DESCRIPTION_LEN})"),
                });
            } else if len > DESCRIPTION_BUDGET_WARN {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: *line,
                    severity: Severity::Warning,
                    rule: "description-budget",
                    message: format!(
                        "description is {len} chars (consider keeping under {DESCRIPTION_BUDGET_WARN} chars to reduce always-on prompt cost)"
                    ),
                });
            }
            if !has_trigger_cue(desc) {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: *line,
                    severity: Severity::Warning,
                    rule: "description-trigger",
                    message: "description does not state when to use the skill (e.g. `Use when ...` or `Use for ...`)".to_owned(),
                });
            }
            let skill_name = parsed
                .fields
                .get("name")
                .map_or_else(|| dir_name.to_owned(), |(_, n)| n.trim().to_owned());
            parsed_descriptions.push((
                skill_name,
                display_file.to_owned(),
                description_tokens(desc),
            ));
        }
        _ => findings.push(Finding {
            file: display_file.to_owned(),
            line: 1,
            severity: Severity::Error,
            rule: "frontmatter-description",
            message: "frontmatter is missing required `description`".to_owned(),
        }),
    }
}

fn discover_skills(paths: &[PathBuf]) -> Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    for path in paths {
        if !path.exists() {
            bail!("skill path does not exist: {}", path.display());
        }
        if path.join("SKILL.md").is_file() {
            dirs.push(path.clone());
            continue;
        }
        if !path.is_dir() {
            bail!("skill path is not a directory: {}", path.display());
        }
        let mut children = Vec::new();
        for entry in
            std::fs::read_dir(path).with_context(|| format!("read directory {}", path.display()))?
        {
            let entry = entry?;
            let child = entry.path();
            let name = entry.file_name();
            if name.to_str().is_some_and(|n| n.starts_with('.')) {
                continue;
            }
            if child.is_dir() && child.join("SKILL.md").is_file() {
                children.push(child);
            }
        }
        children.sort();
        dirs.extend(children);
    }
    Ok(dirs)
}

struct Frontmatter<'a> {
    fields: BTreeMap<String, (usize, String)>,
    body: &'a str,
    body_start_line: usize,
}

fn parse_frontmatter(content: &str) -> Option<Frontmatter<'_>> {
    let mut lines = content.lines().enumerate();
    let (_, first) = lines.next()?;
    if first.trim() != "---" {
        return None;
    }

    let mut fields: BTreeMap<String, (usize, String)> = BTreeMap::new();
    let mut current_multiline: Option<(String, usize, Vec<String>)> = None;
    let mut end_line_idx = None;

    for (idx, line) in lines {
        if line.trim() == "---" {
            if let Some((key, start_line, parts)) = current_multiline.take() {
                fields.insert(key, (start_line, parts.join(" ").trim().to_owned()));
            }
            end_line_idx = Some(idx);
            break;
        }

        if let Some((ref key, start_line, ref mut parts)) = current_multiline {
            if line.starts_with(' ') || line.starts_with('\t') || line.trim().is_empty() {
                parts.push(line.trim().to_owned());
                continue;
            }
            let finished = (key.clone(), start_line, parts.join(" ").trim().to_owned());
            current_multiline = None;
            fields.insert(finished.0, (finished.1, finished.2));
        }

        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((key, raw_val)) = line.split_once(':') {
            let key = key.trim().to_owned();
            let val = raw_val.trim();
            if matches!(val, ">" | "|" | ">-" | "|-") {
                current_multiline = Some((key, idx + 1, Vec::new()));
            } else {
                fields.insert(key, (idx + 1, unquote_yaml(val)));
            }
        }
    }

    let end_idx = end_line_idx?;
    let mut byte_offset = 0;
    for line in content.split_inclusive('\n').take(end_idx + 1) {
        byte_offset += line.len();
    }
    let body = content.get(byte_offset..).unwrap_or("");
    Some(Frontmatter {
        fields,
        body,
        body_start_line: end_idx + 2,
    })
}

fn unquote_yaml(value: &str) -> String {
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        let inner = &value[1..value.len() - 1];
        inner.replace("\\\"", "\"").replace("\\\\", "\\")
    } else if value.len() >= 2 && value.starts_with('\'') && value.ends_with('\'') {
        value[1..value.len() - 1].replace("''", "'")
    } else {
        value.to_owned()
    }
}

fn is_valid_skill_name(name: &str) -> bool {
    if name.is_empty() || name.len() > MAX_NAME_LEN {
        return false;
    }
    if name.starts_with('-') || name.ends_with('-') || name.contains("--") {
        return false;
    }
    name.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn has_trigger_cue(description: &str) -> bool {
    const CUES: &[&str] = &[
        "use when",
        "use for",
        "use before",
        "use after",
        "use to",
        "use whenever",
        "also use",
        "load with",
        "when the user",
        "when asked",
        "when ",
    ];
    let lower = description.to_ascii_lowercase();
    CUES.iter().any(|cue| lower.contains(cue))
}

fn description_tokens(description: &str) -> BTreeSet<String> {
    const STOP: &[&str] = &[
        "the", "and", "for", "with", "use", "when", "that", "this", "from", "into", "not", "are",
        "all", "any", "its", "your", "you", "can", "also", "only", "about", "more", "than",
        "before", "after", "without", "over", "such", "skill", "skills", "agent", "agents", "user",
        "file", "files", "work", "local", "project", "projects", "session", "sessions",
    ];
    description
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(str::to_ascii_lowercase)
        .filter(|w| w.len() >= 3 && !STOP.contains(&w.as_str()))
        .collect()
}

fn check_description_overlap(
    entries: &[(String, String, BTreeSet<String>)],
    findings: &mut Vec<Finding>,
) {
    for i in 0..entries.len() {
        for j in (i + 1)..entries.len() {
            let (name_a, file_a, tok_a) = &entries[i];
            let (name_b, _, tok_b) = &entries[j];
            if tok_a.is_empty() || tok_b.is_empty() {
                continue;
            }
            let intersection = tok_a.intersection(tok_b).count();
            let union = tok_a.union(tok_b).count();
            if union == 0 {
                continue;
            }
            let overlap_pct = (intersection * 100) / union;
            if overlap_pct >= OVERLAP_THRESHOLD_PCT {
                findings.push(Finding {
                    file: file_a.clone(),
                    line: 1,
                    severity: Severity::Warning,
                    rule: "description-overlap",
                    message: format!(
                        "description overlaps heavily with `{name_b}` ({overlap_pct}% token Jaccard); clarify trigger boundaries between `{name_a}` and `{name_b}`"
                    ),
                });
            }
        }
    }
}

fn check_links(
    skill_dir: &Path,
    display_file: &str,
    body_lines: &[&str],
    body_start_line: usize,
    findings: &mut Vec<Finding>,
) {
    let mut in_fence = false;
    for (idx, line) in body_lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let cleaned = strip_inline_code(line);
        for target in extract_markdown_links(&cleaned) {
            if target.is_empty()
                || target.starts_with('#')
                || target.starts_with("http://")
                || target.starts_with("https://")
                || target.starts_with("mailto:")
                || target.contains('<')
                || target.contains('{')
            {
                continue;
            }
            let path_part = target
                .split('#')
                .next()
                .unwrap_or("")
                .split('?')
                .next()
                .unwrap_or("");
            if path_part.is_empty() {
                continue;
            }
            let resolved = skill_dir.join(path_part);
            if !resolved.exists() {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line: body_start_line + idx,
                    severity: Severity::Error,
                    rule: "broken-link",
                    message: format!("relative link `{target}` does not exist"),
                });
            }
        }
    }
}

fn strip_inline_code(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_code = false;
    for ch in line.chars() {
        if ch == '`' {
            in_code = !in_code;
        } else if !in_code {
            out.push(ch);
        }
    }
    out
}

fn extract_markdown_links(line: &str) -> Vec<&str> {
    let mut links = Vec::new();
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'['
            && let Some(close_bracket) = line[i + 1..].find(']')
        {
            let after_bracket = i + 1 + close_bracket + 1;
            if after_bracket < bytes.len()
                && bytes[after_bracket] == b'('
                && let Some(close_paren) = line[after_bracket + 1..].find(')')
            {
                let raw = line[after_bracket + 1..after_bracket + 1 + close_paren].trim();
                // Strip optional markdown title `"..."`
                let target = raw.split_whitespace().next().unwrap_or("");
                links.push(target);
                i = after_bracket + 1 + close_paren + 1;
                continue;
            }
        }
        i += 1;
    }
    links
}

fn check_dots_commands(
    cli_tree: &Command,
    display_file: &str,
    body_lines: &[&str],
    body_start_line: usize,
    findings: &mut Vec<Finding>,
) {
    let mut in_fence = false;
    let mut fence_is_shell = false;

    for (idx, line) in body_lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            if in_fence {
                in_fence = false;
                fence_is_shell = false;
            } else {
                in_fence = true;
                let lang = trimmed
                    .trim_start_matches('`')
                    .trim_start_matches('~')
                    .trim();
                fence_is_shell = matches!(lang, "" | "sh" | "bash" | "zsh" | "shell");
            }
            continue;
        }

        let line_no = body_start_line + idx;
        if in_fence {
            if fence_is_shell
                && !trimmed.starts_with('#')
                && let Some(rest) = strip_dots_prefix(trimmed)
            {
                validate_dots_invocation(cli_tree, rest, display_file, line_no, findings);
            }
            continue;
        }

        for span in extract_inline_code_spans(line) {
            if let Some(rest) = strip_dots_prefix(span.trim()) {
                validate_dots_invocation(cli_tree, rest, display_file, line_no, findings);
            }
        }
    }
}

fn strip_dots_prefix(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("dots ")?;
    Some(rest.trim_start())
}

fn extract_inline_code_spans(line: &str) -> Vec<&str> {
    let mut spans = Vec::new();
    let mut start = None;
    for (idx, ch) in line.char_indices() {
        if ch == '`' {
            if let Some(s) = start.take() {
                spans.push(&line[s..idx]);
            } else {
                start = Some(idx + 1);
            }
        }
    }
    spans
}

fn validate_dots_invocation(
    root: &Command,
    rest: &str,
    display_file: &str,
    line: usize,
    findings: &mut Vec<Finding>,
) {
    let tokens = shell_prefix_tokens(rest);
    if tokens.is_empty() {
        return;
    }

    let mut current = root;
    let mut path = vec!["dots".to_owned()];
    let mut valid_long_flags: BTreeSet<String> = collect_long_flags(current, true);
    let mut i = 0;

    while i < tokens.len() {
        let tok = tokens[i];
        if tok == "--" {
            break;
        }
        if let Some(flag_name) = tok.strip_prefix("--") {
            let flag_name = flag_name.split('=').next().unwrap_or(flag_name);
            if !flag_name.is_empty()
                && !is_placeholder(flag_name)
                && flag_name != "help"
                && flag_name != "version"
                && !valid_long_flags.contains(flag_name)
                && !command_accepts_long_flag(current, flag_name)
            {
                findings.push(Finding {
                    file: display_file.to_owned(),
                    line,
                    severity: Severity::Error,
                    rule: "dots-command-drift",
                    message: format!("unknown flag `--{flag_name}` on `{}`", path.join(" ")),
                });
                return;
            }
            // Skip value token if this flag takes an argument and wasn't `--flag=val`.
            if !tok.contains('=') && flag_takes_value(current, flag_name) {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if tok.starts_with('-') {
            i += 1;
            continue;
        }
        if is_placeholder(tok) {
            // Once a placeholder subcommand or positional argument appears, stop walking subcommands.
            break;
        }

        let has_subcommands = current
            .get_subcommands()
            .any(|sub| !sub.is_hide_set() && sub.get_name() != "help");
        if !has_subcommands {
            // Leaf command; remaining non-flag tokens are positional arguments.
            i += 1;
            continue;
        }

        if let Some(next) = find_subcommand(current, tok) {
            path.push(next.get_name().to_owned());
            current = next;
            valid_long_flags.extend(collect_long_flags(current, false));
            i += 1;
            continue;
        }

        // Some commands (like `dots github ci` / `dots github reviews`) accept positional args
        // alongside subcommands (`args_conflicts_with_subcommands`).
        if command_has_positionals(current) {
            i += 1;
            continue;
        }

        let valid: Vec<_> = current
            .get_subcommands()
            .filter(|sub| !sub.is_hide_set() && sub.get_name() != "help")
            .map(Command::get_name)
            .collect();
        findings.push(Finding {
            file: display_file.to_owned(),
            line,
            severity: Severity::Error,
            rule: "dots-command-drift",
            message: format!(
                "unknown subcommand `{tok}` for `{}` (valid: {})",
                path.join(" "),
                valid.join(", ")
            ),
        });
        return;
    }
}

fn shell_prefix_tokens(rest: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    for raw in rest.split_whitespace() {
        if matches!(raw, "|" | "&&" | "||" | ";" | ">" | ">>" | "<" | "2>&1")
            || raw.starts_with('#')
        {
            break;
        }
        let cleaned = raw.trim_end_matches([',', ';', ')', '.']);
        if !cleaned.is_empty() {
            tokens.push(cleaned);
        }
    }
    tokens
}

fn is_placeholder(token: &str) -> bool {
    if token.is_empty() {
        return true;
    }
    if token.starts_with('<')
        || token.starts_with('[')
        || token.starts_with('$')
        || token.starts_with('"')
        || token.starts_with('\'')
        || token.contains("...")
        || token.contains('/')
        || token.contains(':')
        || token.contains('{')
        || token.contains('*')
        || token.contains('.')
    {
        return true;
    }
    // All-caps tokens like COMMAND, ID, PATH, SNAPSHOT, ROOT are placeholders.
    token
        .chars()
        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_' || c == '-')
        && token.chars().any(|c| c.is_ascii_uppercase())
}

fn find_subcommand<'a>(command: &'a Command, name: &str) -> Option<&'a Command> {
    command
        .get_subcommands()
        .find(|sub| sub.get_name() == name || sub.get_all_aliases().any(|alias| alias == name))
}

fn collect_long_flags(command: &Command, global_only: bool) -> BTreeSet<String> {
    command
        .get_arguments()
        .filter(|arg| !global_only || arg.is_global_set())
        .filter_map(|arg| arg.get_long().map(ToOwned::to_owned))
        .collect()
}

fn command_accepts_long_flag(command: &Command, flag: &str) -> bool {
    command
        .get_arguments()
        .any(|arg| arg.get_long() == Some(flag))
}

fn flag_takes_value(command: &Command, flag: &str) -> bool {
    command
        .get_arguments()
        .find(|arg| arg.get_long() == Some(flag))
        .is_some_and(|arg| arg.get_action().takes_values())
}

fn command_has_positionals(command: &Command) -> bool {
    command.get_positionals().next().is_some()
}

fn render_text(report: &Report) -> String {
    let mut out = String::new();
    for finding in &report.findings {
        let level = match finding.severity {
            Severity::Error => "error",
            Severity::Warning => "warning",
        };
        let _ = writeln!(
            out,
            "{}:{}: {} [{}]: {}",
            finding.file, finding.line, level, finding.rule, finding.message
        );
    }
    let _ = writeln!(
        out,
        "Linted {} skill(s): {} error(s), {} warning(s)",
        report.skill_count, report.errors, report.warnings
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "dots-skills-lint-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn catches_broken_links_and_dots_command_drift() {
        let root = temp_dir("drift");
        let skill = root.join("demo");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: demo\ndescription: Use when testing static skill lint checks.\n---\n\n# Demo\n\nSee [missing](references/nope.md).\n\nRun `dots task bogus-cmd` and `dots memory read --path foo.md`.\nValid: `dots github watch add <url> --json` and `dots gh watch add <url>`.\n",
        )
        .unwrap();

        let report = lint_paths(std::slice::from_ref(&root)).unwrap();
        let rules: Vec<&str> = report.findings.iter().map(|f| f.rule).collect();
        assert!(
            rules.contains(&"broken-link"),
            "findings: {:?}",
            report.findings
        );
        assert_eq!(
            report
                .findings
                .iter()
                .filter(|f| f.rule == "dots-command-drift")
                .count(),
            2,
            "findings: {:?}",
            report.findings
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn flags_description_overlap_and_missing_trigger() {
        let root = temp_dir("overlap");
        for (name, desc) in [
            (
                "alpha",
                "Publish pull requests and monitor checks on GitHub repositories.",
            ),
            (
                "beta",
                "Publish pull requests and monitor checks on GitHub repositories.",
            ),
        ] {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("SKILL.md"),
                format!("---\nname: {name}\ndescription: {desc}\n---\n\n# {name}\n\nBody.\n"),
            )
            .unwrap();
        }

        let report = lint_paths(std::slice::from_ref(&root)).unwrap();
        let rules: Vec<&str> = report.findings.iter().map(|f| f.rule).collect();
        assert!(rules.contains(&"description-trigger"));
        assert!(rules.contains(&"description-overlap"));
        assert_eq!(report.errors, 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
