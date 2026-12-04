use std::fmt::Write as _;

use anyhow::Result;
use github_inspect::{GitHub, Repository, pr};

use crate::command::GitHubPrArgs;

pub(super) fn run(
    provider: &GitHub<'_>,
    args: &GitHubPrArgs,
    repo: Option<&Repository>,
    json: bool,
) -> Result<String> {
    let target = args.pr.as_deref().or(args.target.as_deref());
    let status = pr::inspect(provider, target, repo)?;
    if json {
        if args.digest {
            return Ok(crate::json::render(serde_json::json!({
                "url": status.url,
                "number": status.number,
                "head_oid": status.head_oid,
                "digest": status.digest(),
            })));
        }
        return Ok(crate::json::render(serde_json::to_value(status)?));
    }
    if args.digest {
        return Ok(crate::render::printable(&status.digest()));
    }
    Ok(render_status(&status))
}

fn render_status(status: &pr::PrStatus) -> String {
    let short_head = status.head_oid.get(..12).unwrap_or(&status.head_oid);
    let mut out = format!(
        "{} ({}{})\nTitle: {}\nBranch: {} -> {} · head {}\nMerge: {} ({}) · review_decision: {}\n",
        status.url,
        status.state,
        if status.is_draft { ", DRAFT" } else { "" },
        status.title,
        status.head_ref,
        status.base_ref,
        short_head,
        status.mergeable,
        status.merge_state_status,
        status.review_decision.as_deref().unwrap_or("NONE"),
    );

    render_checks(&mut out, &status.checks);
    render_reviews(&mut out, &status.reviews);
    render_comments(&mut out, &status.comments);
    render_threads(&mut out, &status.threads);

    crate::render::printable(&out)
}

fn render_checks(out: &mut String, c: &pr::ChecksSummary) {
    let _ = writeln!(
        out,
        "\nCI: {} failed, {} pending, {} cancelled, {} passed, {} skipped, {} neutral, {} unknown (total {})",
        c.failed, c.pending, c.cancelled, c.passed, c.skipped, c.neutral, c.unknown, c.total
    );
    for item in &c.non_passing {
        let req = if item.required {
            "required"
        } else {
            "optional"
        };
        let origin = item
            .workflow
            .as_deref()
            .or(item.app.as_deref())
            .unwrap_or("-");
        let _ = writeln!(
            out,
            "  {} | {} | {} ({}) | {req}",
            item.bucket.to_uppercase(),
            origin,
            item.name,
            item.state
        );
        if let Some(url) = &item.details_url {
            let _ = writeln!(out, "    Details: {url}");
        }
    }
}

fn render_reviews(out: &mut String, reviews: &pr::ReviewsSummary) {
    let _ = writeln!(
        out,
        "\nReviews: {} total ({} unique authors)",
        reviews.total,
        reviews.latest_by_author.len()
    );
    for r in &reviews.latest_by_author {
        let sha = r
            .commit_oid
            .as_deref()
            .and_then(|s| s.get(..7))
            .unwrap_or("-");
        let _ = writeln!(
            out,
            "  {} [{}] · {} @ {}",
            r.author, r.author_type, r.state, sha
        );
        if !r.body_preview.trim().is_empty() {
            let preview = single_line(&r.body_preview, 220);
            let _ = writeln!(
                out,
                "    {}{}",
                preview,
                if r.body_truncated { " [...]" } else { "" }
            );
        }
    }
}

fn render_comments(out: &mut String, comments: &pr::CommentsSummary) {
    if comments.total == 0 {
        return;
    }
    let _ = writeln!(
        out,
        "\nIssue comments: {} total (showing latest {})",
        comments.total,
        comments.recent.len().min(5)
    );
    let tail_start = comments.recent.len().saturating_sub(5);
    for comment in &comments.recent[tail_start..] {
        let preview = single_line(&comment.body_preview, 360);
        let _ = writeln!(
            out,
            "  {} [{}] @ {}: {}{}",
            comment.author,
            comment.author_type,
            comment.updated_at,
            preview,
            if comment.body_truncated { " [...]" } else { "" }
        );
    }
}

fn render_threads(out: &mut String, threads: &pr::ThreadsSummary) {
    let _ = writeln!(
        out,
        "\nReview threads: {} total, {} unresolved ({} outdated)",
        threads.total, threads.unresolved, threads.unresolved_outdated
    );
    for t in &threads.unresolved_items {
        let line = t.line.map_or_else(|| "-".into(), |l| l.to_string());
        let _ = writeln!(
            out,
            "  {}:{} · {} · {} comments{}",
            t.path,
            line,
            t.author,
            t.comments_total,
            if t.outdated { " (outdated)" } else { "" }
        );
        if !t.preview.is_empty() {
            let _ = writeln!(
                out,
                "    {}{}",
                single_line(&t.preview, 200),
                if t.truncated { " [...]" } else { "" }
            );
        }
        let _ = writeln!(out, "    Ref: {}", t.reference);
    }
}

fn single_line(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
            }
            prev_space = true;
        } else {
            out.push(ch);
            prev_space = false;
        }
        if out.chars().count() >= max_chars {
            break;
        }
    }
    out.trim().to_owned()
}
