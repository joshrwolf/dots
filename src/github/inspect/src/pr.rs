//! Unified single-query PR readiness status and deterministic wake digest.
use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use unicode_segmentation::UnicodeSegmentation as _;

use crate::reviews::{ThreadRef, graphql, resolve_pr};
use crate::{Error, Provider, Repository, Result, target};

const QUERY: &str = r"query($owner:String!,$repo:String!,$number:Int!){
 repository(owner:$owner,name:$repo){
  pullRequest(number:$number){
   url number title state isDraft baseRefName headRefName headRefOid mergeable mergeStateStatus reviewDecision
   commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){totalCount nodes{
    __typename
    ... on CheckRun{name status conclusion detailsUrl isRequired(pullRequestNumber:$number) checkSuite{app{slug} workflowRun{workflow{name}}}}
    ... on StatusContext{context state targetUrl isRequired(pullRequestNumber:$number)}
   }}}}}}
   reviews(last:50){totalCount nodes{id state submittedAt body commit{oid} author{__typename login}}}
   comments(last:30){totalCount nodes{id createdAt updatedAt body author{__typename login}}}
   reviewThreads(last:100){totalCount nodes{id isResolved isOutdated path line comments(first:1){totalCount nodes{id author{__typename login} body}} lastComment:comments(last:1){nodes{id}}}}
  }
 }
}";

#[derive(Debug, Clone, Serialize)]
pub struct PrStatus {
    pub url: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    pub is_draft: bool,
    pub base_ref: String,
    pub head_ref: String,
    pub head_oid: String,
    pub mergeable: String,
    pub merge_state_status: String,
    pub review_decision: Option<String>,
    pub checks: ChecksSummary,
    pub reviews: ReviewsSummary,
    pub comments: CommentsSummary,
    pub threads: ThreadsSummary,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ChecksSummary {
    pub total: usize,
    pub passed: usize,
    pub failed: usize,
    pub pending: usize,
    pub cancelled: usize,
    pub skipped: usize,
    pub neutral: usize,
    pub unknown: usize,
    pub rollup_state: Option<String>,
    pub non_passing: Vec<CheckItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckItem {
    pub name: String,
    pub bucket: String,
    pub state: String,
    pub required: bool,
    pub workflow: Option<String>,
    pub app: Option<String>,
    pub details_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ReviewsSummary {
    pub total: usize,
    pub latest_by_author: Vec<ReviewItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReviewItem {
    pub id: String,
    pub author: String,
    pub author_type: String,
    pub state: String,
    pub submitted_at: Option<String>,
    pub commit_oid: Option<String>,
    pub body_preview: String,
    pub body_truncated: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct CommentsSummary {
    pub total: usize,
    pub recent: Vec<IssueComment>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IssueComment {
    pub id: String,
    pub author: String,
    pub author_type: String,
    pub created_at: String,
    pub updated_at: String,
    pub body_preview: String,
    pub body_truncated: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ThreadsSummary {
    pub total: usize,
    pub unresolved: usize,
    pub unresolved_outdated: usize,
    pub unresolved_items: Vec<UnresolvedThread>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UnresolvedThread {
    pub reference: ThreadRef,
    pub node_id: String,
    pub path: String,
    pub line: Option<u64>,
    pub outdated: bool,
    pub comments_total: usize,
    pub last_comment_id: Option<String>,
    pub author: String,
    pub preview: String,
    pub truncated: bool,
}

impl PrStatus {
    /// Deterministic, timestamp-free readiness fingerprint suitable for `wake --on change`.
    #[must_use]
    pub fn digest(&self) -> String {
        let mut out = String::new();
        let short_head = self.head_oid.get(..12).unwrap_or(&self.head_oid);
        let _ = writeln!(
            out,
            "pr={} state={} draft={} head={} mergeable={} merge_state={} review_decision={}",
            self.number,
            self.state,
            self.is_draft,
            short_head,
            self.mergeable,
            self.merge_state_status,
            self.review_decision.as_deref().unwrap_or("NONE"),
        );
        let _ = writeln!(
            out,
            "ci: total={} failed={} pending={} cancelled={} passed={} skipped={} neutral={} unknown={}",
            self.checks.total,
            self.checks.failed,
            self.checks.pending,
            self.checks.cancelled,
            self.checks.passed,
            self.checks.skipped,
            self.checks.neutral,
            self.checks.unknown,
        );
        let mut non_passing: Vec<_> = self.checks.non_passing.iter().collect();
        non_passing.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.state.cmp(&b.state)));
        for c in non_passing {
            let req = if c.required { "req" } else { "opt" };
            let _ = writeln!(
                out,
                "  check: {}={}({})[{}]",
                c.name, c.bucket, c.state, req
            );
        }

        let _ = writeln!(out, "reviews: total={}", self.reviews.total);
        for r in &self.reviews.latest_by_author {
            let sha = r
                .commit_oid
                .as_deref()
                .and_then(|s| s.get(..7))
                .unwrap_or("-");
            let _ = writeln!(out, "  review: {}={}@{}", r.author, r.state, sha);
        }

        let _ = writeln!(out, "comments: total={}", self.comments.total);
        let tail_start = self.comments.recent.len().saturating_sub(5);
        for c in &self.comments.recent[tail_start..] {
            let _ = writeln!(out, "  comment: {}({})@{}", c.author, c.id, c.updated_at);
        }

        let _ = writeln!(
            out,
            "threads: total={} unresolved={} outdated={}",
            self.threads.total, self.threads.unresolved, self.threads.unresolved_outdated
        );
        let mut threads: Vec<_> = self.threads.unresolved_items.iter().collect();
        threads.sort_by(|a, b| a.node_id.cmp(&b.node_id));
        for t in threads {
            let _ = writeln!(
                out,
                "  thread: {}:{}:{}",
                t.node_id,
                t.comments_total,
                t.last_comment_id.as_deref().unwrap_or("-")
            );
        }
        out
    }
}

/// Inspect one pull request's combined CI, review, comment, and thread status in one GraphQL call.
pub fn inspect(
    provider: &impl Provider,
    pr: Option<&str>,
    repository: Option<&Repository>,
) -> Result<PrStatus> {
    let (repo, number) = resolve_pr(provider, pr, repository)?;
    let data: Data = graphql(
        provider,
        &repo,
        &format!("query={QUERY}"),
        &[
            format!("owner={}", repo.owner),
            format!("repo={}", repo.repo),
            format!("number={number}"),
        ],
    )?;
    let raw = data
        .repository
        .and_then(|r| r.pull_request)
        .ok_or_else(|| Error::InvalidResponse("GitHub omitted pull request data".into()))?;
    let head_oid = target::sha(&raw.head_ref_oid)?;

    let checks = parse_checks(raw.commits);
    let reviews = parse_reviews(raw.reviews);
    let comments = parse_comments(raw.comments);
    let threads = parse_threads(raw.review_threads, &repo, raw.number, &head_oid);

    Ok(PrStatus {
        url: raw.url,
        number: raw.number,
        title: raw.title,
        state: raw.state,
        is_draft: raw.is_draft,
        base_ref: raw.base_ref_name,
        head_ref: raw.head_ref_name,
        head_oid,
        mergeable: raw.mergeable,
        merge_state_status: raw.merge_state_status,
        review_decision: raw.review_decision,
        checks,
        reviews,
        comments,
        threads,
    })
}

fn parse_checks(commits: Option<CommitsConnection>) -> ChecksSummary {
    let mut summary = ChecksSummary::default();
    let Some(rollup) = commits
        .and_then(|c| c.nodes.into_iter().next())
        .and_then(|n| n.commit.status_check_rollup)
    else {
        return summary;
    };
    summary.rollup_state = rollup.state;
    summary.total = rollup.contexts.total_count;

    for ctx in rollup.contexts.nodes {
        match ctx {
            RollupContext::CheckRun {
                name,
                status,
                conclusion,
                details_url,
                is_required,
                check_suite,
            } => {
                let (bucket, state) = classify_check_run(&status, conclusion.as_deref());
                bump_bucket(&mut summary, bucket);
                if matches!(bucket, "fail" | "pending" | "cancel" | "unknown") {
                    summary.non_passing.push(CheckItem {
                        name,
                        bucket: bucket.into(),
                        state,
                        required: is_required.unwrap_or(false),
                        workflow: check_suite
                            .as_ref()
                            .and_then(|s| s.workflow_run.as_ref())
                            .and_then(|r| r.workflow.as_ref())
                            .map(|w| w.name.clone()),
                        app: check_suite
                            .as_ref()
                            .and_then(|s| s.app.as_ref())
                            .map(|a| a.slug.clone()),
                        details_url,
                    });
                }
            }
            RollupContext::StatusContext {
                context,
                state,
                target_url,
                is_required,
            } => {
                let bucket = classify_status_context(&state);
                bump_bucket(&mut summary, bucket);
                if matches!(bucket, "fail" | "pending" | "cancel" | "unknown") {
                    summary.non_passing.push(CheckItem {
                        name: context,
                        bucket: bucket.into(),
                        state,
                        required: is_required.unwrap_or(false),
                        workflow: None,
                        app: None,
                        details_url: target_url,
                    });
                }
            }
            RollupContext::Other => {
                summary.unknown += 1;
            }
        }
    }
    summary.non_passing.sort_by(|a, b| {
        bucket_rank(&a.bucket)
            .cmp(&bucket_rank(&b.bucket))
            .then_with(|| b.required.cmp(&a.required))
            .then_with(|| a.name.cmp(&b.name))
    });
    summary
}

fn classify_check_run(status: &str, conclusion: Option<&str>) -> (&'static str, String) {
    if status != "COMPLETED" {
        return ("pending", status.to_owned());
    }
    match conclusion.unwrap_or("UNKNOWN") {
        "SUCCESS" => ("pass", "SUCCESS".into()),
        "SKIPPED" => ("skip", "SKIPPED".into()),
        "NEUTRAL" => ("neutral", "NEUTRAL".into()),
        "CANCELLED" => ("cancel", "CANCELLED".into()),
        "FAILURE" | "TIMED_OUT" | "STARTUP_FAILURE" | "ACTION_REQUIRED" | "STALE" => {
            ("fail", conclusion.unwrap_or("FAILURE").into())
        }
        other => ("unknown", other.to_owned()),
    }
}

fn classify_status_context(state: &str) -> &'static str {
    match state {
        "SUCCESS" => "pass",
        "PENDING" | "EXPECTED" => "pending",
        "FAILURE" | "ERROR" => "fail",
        _ => "unknown",
    }
}

fn bump_bucket(summary: &mut ChecksSummary, bucket: &str) {
    match bucket {
        "pass" => summary.passed += 1,
        "fail" => summary.failed += 1,
        "pending" => summary.pending += 1,
        "cancel" => summary.cancelled += 1,
        "skip" => summary.skipped += 1,
        "neutral" => summary.neutral += 1,
        _ => summary.unknown += 1,
    }
}

fn bucket_rank(bucket: &str) -> u8 {
    match bucket {
        "fail" => 0,
        "cancel" => 1,
        "pending" => 2,
        "unknown" => 3,
        _ => 4,
    }
}

fn parse_reviews(reviews: ReviewsConnection) -> ReviewsSummary {
    let mut latest: BTreeMap<String, ReviewItem> = BTreeMap::new();
    for r in reviews.nodes {
        // Empty-body COMMENTED reviews are GitHub's wrappers for inline thread replies.
        if r.state == "COMMENTED" && r.body.trim().is_empty() {
            continue;
        }
        let (author, author_type) = match r.author {
            Some(a) => (a.login, a.typename),
            None => ("[deleted]".into(), "Unknown".into()),
        };
        let commit_oid = r.commit.map(|c| c.oid);
        let (body_preview, body_truncated) = bounded(&r.body, 400);
        // Do not let a COMMENTED review on the same commit erase an APPROVED/CHANGES_REQUESTED verdict.
        if r.state == "COMMENTED"
            && let Some(prev) = latest.get(&author)
            && matches!(prev.state.as_str(), "APPROVED" | "CHANGES_REQUESTED")
            && prev.commit_oid == commit_oid
        {
            continue;
        }
        latest.insert(
            author.clone(),
            ReviewItem {
                id: r.id,
                author,
                author_type,
                state: r.state,
                submitted_at: r.submitted_at,
                commit_oid,
                body_preview,
                body_truncated,
            },
        );
    }
    ReviewsSummary {
        total: reviews.total_count,
        latest_by_author: latest.into_values().collect(),
    }
}

fn parse_comments(comments: CommentsConnection) -> CommentsSummary {
    let recent = comments
        .nodes
        .into_iter()
        .map(|c| {
            let (author, author_type) = match c.author {
                Some(a) => (a.login, a.typename),
                None => ("[deleted]".into(), "Unknown".into()),
            };
            let (body_preview, body_truncated) = bounded(&c.body, 400);
            IssueComment {
                id: c.id,
                author,
                author_type,
                created_at: c.created_at,
                updated_at: c.updated_at,
                body_preview,
                body_truncated,
            }
        })
        .collect();
    CommentsSummary {
        total: comments.total_count,
        recent,
    }
}

fn parse_threads(
    threads: ThreadsConnection,
    repo: &Repository,
    number: u64,
    head_oid: &str,
) -> ThreadsSummary {
    let mut unresolved = 0;
    let mut unresolved_outdated = 0;
    let mut unresolved_items = Vec::new();
    for t in threads.nodes {
        if t.is_resolved {
            continue;
        }
        unresolved += 1;
        if t.is_outdated {
            unresolved_outdated += 1;
        }
        let first = t.comments.nodes.into_iter().next();
        let (author, preview, truncated) = match first {
            Some(c) => {
                let author = c.author.map_or_else(|| "[deleted]".into(), |a| a.login);
                let (text, trunc) = bounded(&c.body, 280);
                (author, text, trunc)
            }
            None => ("[empty]".into(), String::new(), false),
        };
        let last_comment_id = t.last_comment.nodes.into_iter().next().map(|n| n.id);
        let reference = ThreadRef::new(repo.clone(), number, head_oid.to_owned(), t.id.clone());
        unresolved_items.push(UnresolvedThread {
            reference,
            node_id: t.id,
            path: t.path,
            line: t.line,
            outdated: t.is_outdated,
            comments_total: t.comments.total_count,
            last_comment_id,
            author,
            preview,
            truncated,
        });
    }
    ThreadsSummary {
        total: threads.total_count,
        unresolved,
        unresolved_outdated,
        unresolved_items,
    }
}

fn bounded(value: &str, limit: usize) -> (String, bool) {
    let mut text = String::new();
    for grapheme in value.graphemes(true) {
        if text.len() + grapheme.len() > limit {
            break;
        }
        text.push_str(grapheme);
    }
    let truncated = text.len() != value.len();
    (text, truncated)
}

#[derive(Deserialize)]
struct Data {
    repository: Option<RepoNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoNode {
    pull_request: Option<PullRequestNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullRequestNode {
    url: String,
    number: u64,
    title: String,
    state: String,
    is_draft: bool,
    base_ref_name: String,
    head_ref_name: String,
    head_ref_oid: String,
    mergeable: String,
    merge_state_status: String,
    review_decision: Option<String>,
    commits: Option<CommitsConnection>,
    reviews: ReviewsConnection,
    comments: CommentsConnection,
    review_threads: ThreadsConnection,
}

#[derive(Deserialize)]
struct CommitsConnection {
    nodes: Vec<CommitNode>,
}

#[derive(Deserialize)]
struct CommitNode {
    commit: CommitDetail,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitDetail {
    status_check_rollup: Option<StatusCheckRollup>,
}

#[derive(Deserialize)]
struct StatusCheckRollup {
    state: Option<String>,
    contexts: ContextsConnection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContextsConnection {
    total_count: usize,
    nodes: Vec<RollupContext>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum RollupContext {
    #[serde(rename_all = "camelCase")]
    CheckRun {
        name: String,
        status: String,
        conclusion: Option<String>,
        details_url: Option<String>,
        is_required: Option<bool>,
        check_suite: Option<CheckSuite>,
    },
    #[serde(rename_all = "camelCase")]
    StatusContext {
        context: String,
        state: String,
        target_url: Option<String>,
        is_required: Option<bool>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckSuite {
    app: Option<AppNode>,
    workflow_run: Option<WorkflowRunNode>,
}

#[derive(Deserialize)]
struct AppNode {
    slug: String,
}

#[derive(Deserialize)]
struct WorkflowRunNode {
    workflow: Option<WorkflowNode>,
}

#[derive(Deserialize)]
struct WorkflowNode {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewsConnection {
    total_count: usize,
    nodes: Vec<ReviewNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewNode {
    id: String,
    state: String,
    submitted_at: Option<String>,
    body: String,
    commit: Option<OidNode>,
    author: Option<AuthorNode>,
}

#[derive(Deserialize)]
struct OidNode {
    oid: String,
}

#[derive(Deserialize)]
struct AuthorNode {
    #[serde(rename = "__typename")]
    typename: String,
    login: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentsConnection {
    total_count: usize,
    nodes: Vec<CommentNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentNode {
    id: String,
    created_at: String,
    updated_at: String,
    body: String,
    author: Option<AuthorNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadsConnection {
    total_count: usize,
    nodes: Vec<ThreadNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadNode {
    id: String,
    is_resolved: bool,
    is_outdated: bool,
    path: String,
    line: Option<u64>,
    comments: ThreadComments,
    last_comment: LastCommentConnection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadComments {
    total_count: usize,
    nodes: Vec<ThreadCommentNode>,
}

#[derive(Deserialize)]
struct ThreadCommentNode {
    author: Option<AuthorNode>,
    body: String,
}

#[derive(Deserialize)]
struct LastCommentConnection {
    nodes: Vec<IdNode>,
}

#[derive(Deserialize)]
struct IdNode {
    id: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt as _;
    use std::process::{ExitStatus, Output};

    struct FakeProvider {
        response: String,
    }

    impl Provider for FakeProvider {
        fn gh(&self, _args: &[&str]) -> Result<Output> {
            Ok(Output {
                status: ExitStatus::from_raw(0),
                stdout: self.response.as_bytes().to_vec(),
                stderr: Vec::new(),
            })
        }
        fn local_head(&self) -> Result<Option<String>> {
            Ok(None)
        }
    }

    const SAMPLE_PR_JSON: &str = r#"{
        "data": {
            "repository": {
                "pullRequest": {
                    "url": "https://github.com/acme/app/pull/42",
                    "number": 42,
                    "title": "fix(lock): handle partial commit",
                    "state": "OPEN",
                    "isDraft": false,
                    "baseRefName": "main",
                    "headRefName": "fix-lock",
                    "headRefOid": "1111111111111111111111111111111111111111",
                    "mergeable": "MERGEABLE",
                    "mergeStateStatus": "BLOCKED",
                    "reviewDecision": "APPROVED",
                    "commits": {
                        "nodes": [{
                            "commit": {
                                "oid": "1111111111111111111111111111111111111111",
                                "statusCheckRollup": {
                                    "state": "FAILURE",
                                    "contexts": {
                                        "totalCount": 3,
                                        "nodes": [
                                            {
                                                "__typename": "CheckRun",
                                                "name": "unit-tests",
                                                "status": "COMPLETED",
                                                "conclusion": "SUCCESS",
                                                "detailsUrl": "https://github.com/acme/app/runs/1",
                                                "isRequired": true,
                                                "checkSuite": { "app": { "slug": "github-actions" }, "workflowRun": { "workflow": { "name": "CI" } } }
                                            },
                                            {
                                                "__typename": "CheckRun",
                                                "name": "External Checks (presubmit)",
                                                "status": "COMPLETED",
                                                "conclusion": "FAILURE",
                                                "detailsUrl": "https://checks.example.com/runs/abc",
                                                "isRequired": true,
                                                "checkSuite": { "app": { "slug": "ext-checks" }, "workflowRun": null }
                                            },
                                            {
                                                "__typename": "StatusContext",
                                                "context": "lint-status",
                                                "state": "PENDING",
                                                "targetUrl": "https://ci.example.com/lint",
                                                "isRequired": false
                                            }
                                        ]
                                    }
                                }
                            }
                        }]
                    },
                    "reviews": {
                        "totalCount": 2,
                        "nodes": [
                            {
                                "id": "PRR_1",
                                "state": "COMMENTED",
                                "submittedAt": "2026-12-04T10:00:00Z",
                                "body": "_Automated review by unblok_",
                                "commit": { "oid": "1111111111111111111111111111111111111111" },
                                "author": { "__typename": "User", "login": "alice-dev" }
                            },
                            {
                                "id": "PRR_2",
                                "state": "APPROVED",
                                "submittedAt": "2026-12-04T10:05:00Z",
                                "body": "_Automated review by unblok_ LGTM",
                                "commit": { "oid": "1111111111111111111111111111111111111111" },
                                "author": { "__typename": "User", "login": "alice-dev" }
                            }
                        ]
                    },
                    "comments": {
                        "totalCount": 1,
                        "nodes": [{
                            "id": "IC_1",
                            "createdAt": "2026-12-04T10:01:00Z",
                            "updatedAt": "2026-12-04T10:06:00Z",
                            "body": "<!-- code-reviewer status=done -->",
                            "author": { "__typename": "Bot", "login": "platform-bot" }
                        }]
                    },
                    "reviewThreads": {
                        "totalCount": 2,
                        "nodes": [
                            {
                                "id": "PRRT_open",
                                "isResolved": false,
                                "isOutdated": false,
                                "path": "pkg/lock.go",
                                "line": 42,
                                "comments": {
                                    "totalCount": 1,
                                    "nodes": [{
                                        "author": { "__typename": "User", "login": "alice-dev" },
                                        "body": "Nit: drop else after return."
                                    }]
                                },
                                "lastComment": { "nodes": [{ "id": "PRRC_1" }] }
                            },
                            {
                                "id": "PRRT_closed",
                                "isResolved": true,
                                "isOutdated": true,
                                "path": "pkg/old.go",
                                "line": 10,
                                "comments": { "totalCount": 2, "nodes": [] },
                                "lastComment": { "nodes": [] }
                            }
                        ]
                    }
                }
            }
        }
    }"#;

    #[test]
    fn inspect_and_digest_cover_ci_reviews_comments_and_threads() {
        let provider = FakeProvider {
            response: SAMPLE_PR_JSON.to_owned(),
        };
        let status = inspect(&provider, Some("https://github.com/acme/app/pull/42"), None).unwrap();

        assert_eq!(status.number, 42);
        assert_eq!(status.checks.passed, 1);
        assert_eq!(status.checks.failed, 1);
        assert_eq!(status.checks.pending, 1);
        assert_eq!(status.checks.non_passing.len(), 2);
        assert_eq!(
            status.checks.non_passing[0].details_url.as_deref(),
            Some("https://checks.example.com/runs/abc")
        );
        assert_eq!(status.reviews.latest_by_author.len(), 1);
        assert_eq!(status.reviews.latest_by_author[0].state, "APPROVED");
        assert_eq!(status.comments.total, 1);
        assert_eq!(status.threads.unresolved, 1);
        assert_eq!(status.threads.unresolved_items[0].node_id, "PRRT_open");

        let d1 = status.digest();
        let d2 = status.digest();
        assert_eq!(d1, d2);
        assert!(d1.contains("pr=42 state=OPEN draft=false head=111111111111"));
        assert!(d1.contains("check: External Checks (presubmit)=fail(FAILURE)[req]"));
        assert!(d1.contains("review: alice-dev=APPROVED@1111111"));
        assert!(d1.contains("comment: platform-bot(IC_1)@2026-12-04T10:06:00Z"));
        assert!(d1.contains("thread: PRRT_open:1:PRRC_1"));
    }

    #[test]
    fn reply_and_resolve_mutations_parse_and_validate() {
        use crate::reviews;
        use std::cell::RefCell;

        struct QueueProvider(RefCell<Vec<String>>);
        impl Provider for QueueProvider {
            fn gh(&self, _args: &[&str]) -> Result<Output> {
                let body = self.0.borrow_mut().remove(0);
                Ok(Output {
                    status: ExitStatus::from_raw(0),
                    stdout: body.into_bytes(),
                    stderr: Vec::new(),
                })
            }
            fn local_head(&self) -> Result<Option<String>> {
                Ok(None)
            }
        }

        let thread_ref: ThreadRef =
            "thread:github.com/acme/app:42:1111111111111111111111111111111111111111:PRRT_open"
                .parse()
                .unwrap();

        let empty_provider = QueueProvider(RefCell::new(vec![]));
        assert!(reviews::reply(&empty_provider, &thread_ref, "   ", false).is_err());

        let provider = QueueProvider(RefCell::new(vec![
            r#"{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"PRRC_9","url":"https://github.com/acme/app/pull/42#discussion_r9","createdAt":"2026-12-04T12:00:00Z"}}}}"#.to_owned(),
            r#"{"data":{"resolveReviewThread":{"thread":{"id":"PRRT_open","isResolved":true}}}}"#.to_owned(),
        ]));
        let res = reviews::reply(&provider, &thread_ref, ":robot: Fixed.", true).unwrap();
        assert_eq!(res.comment_id, "PRRC_9");
        assert!(res.resolved);

        let mismatch = QueueProvider(RefCell::new(vec![
            r#"{"data":{"resolveReviewThread":{"thread":{"id":"PRRT_other","isResolved":true}}}}"#
                .to_owned(),
        ]));
        assert!(reviews::resolve(&mismatch, &thread_ref).is_err());
    }
}
