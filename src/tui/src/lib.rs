//! Shared terminal UI primitives for Rex and Kitty-capable terminals:
//! raw-mode lifecycle, split-safe input with OSC/APC reply parsing,
//! terminal-derived themes, multi-row Kitty graphics Unicode placeholders
//! with frame-based caching, bundled typography + 2D rasterization, and
//! offline frame capture.

pub mod canvas;
pub mod input;
pub mod kitty;
pub mod shot;
pub mod terminal;
pub mod theme;
