//! Read-only review-thread discovery and exact, bounded conversation evidence.
mod threads;
mod wire;

pub use threads::{
    Comment, Context, ListOptions, Listing, Location, Preview, ReplyResult, ResolveResult, Subject,
    Summary, Text, Thread, ThreadOptions, ThreadRef, list, reply, resolve, thread,
};
pub(crate) use threads::{graphql, resolve_pr, valid_node};
