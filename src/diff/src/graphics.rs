//! File headers drawn as kitty graphics images through Unicode
//! placeholders, in terminals that answer the graphics query.

use dots_tui::canvas::{Fonts, Weight, paint, skia};
use dots_tui::kitty::{ImageCache, MAX_CELLS};
use dots_tui::terminal::cell_pixels;
use tiny_skia::{FillRule, PathBuilder, Pixmap, Stroke, Transform};

use crate::app::{App, Line};
use crate::repo::Status;
use crate::theme::{Rgb, mix};

/// One header image's content; equal specs share an image.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Spec {
    path: String,
    /// The base path of a rename.
    from: Option<String>,
    /// A mode change, as text.
    note: Option<String>,
    folded: bool,
    status: Status,
    counts: Option<(u32, u32)>,
    reviewed: bool,
    cols: u16,
    /// Foreground, muted, green, red, amber and background.
    colors: [Rgb; 6],
    cell: (u16, u16),
}

pub(crate) struct Graphics {
    fonts: Fonts,
    images: ImageCache<Spec>,
}

impl std::fmt::Debug for Graphics {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Graphics")
            .field("images", &self.images.len())
            .finish_non_exhaustive()
    }
}

impl Graphics {
    pub(crate) fn new() -> Self {
        Self {
            fonts: Fonts::new(),
            images: ImageCache::default(),
        }
    }

    /// Sets the images of the headers the laid-out view shows in
    /// `app.header_images`. Returns what to send the terminal before the
    /// frame: images it has not seen, and deletions of old ones.
    pub(crate) fn prepare(&mut self, app: &mut App) -> String {
        app.header_images.clear();
        let mut out = String::new();
        let fonts = &mut self.fonts;
        self.images.begin();
        let cell = cell_pixels();
        let cols = app.areas.diff.width.min(MAX_CELLS);
        for file in shown_headers(app) {
            let spec = spec_for(app, file, cols, cell);
            let id = self
                .images
                .get(&spec, spec.cols, 1, &mut out, |spec| render(fonts, spec));
            app.header_images.insert(file, id);
        }
        self.images.evict(&mut out);
        out
    }

    /// Deletes every image this viewer transmitted.
    pub(crate) fn clear(&mut self) -> String {
        let mut out = String::new();
        self.images.clear(&mut out);
        out
    }
}

/// The files whose header shows, wholly or in part, in the laid-out view.
fn shown_headers(app: &App) -> Vec<usize> {
    if app.stream.is_none() {
        return Vec::new();
    }
    let mut files: Vec<usize> = app.pinned_header().into_iter().collect();
    let top = app.global_top();
    for y in 0..app.areas.diff.height {
        if let Line::Header { file, .. } = app.line_at(top + u32::from(y))
            && !files.contains(&file)
        {
            files.push(file);
        }
    }
    files
}

/// What the header image of `file` shows.
fn spec_for(app: &App, file: usize, cols: u16, cell: (u16, u16)) -> Spec {
    let stream = app
        .stream
        .as_ref()
        .expect("headers are drawn for a loaded stream");
    let f = &stream.files[file];
    let p = &app.palette.rgb;
    Spec {
        path: f.change.path.clone(),
        from: f.change.from.clone(),
        note: app.header_note(&f.change),
        folded: f.folded,
        status: f.change.status,
        counts: f.counts(),
        reviewed: f.reviewed,
        cols,
        colors: [p.fg, p.muted, p.green, p.red, p.amber, p.header_bg],
        cell,
    }
}

/// Draws the header image of the file at the top of the view to a PNG,
/// to check it without a terminal.
#[cfg(feature = "dev")]
pub(crate) fn header_picture(app: &App, cols: u16, path: &std::path::Path) -> anyhow::Result<()> {
    let mut fonts = Fonts::new();
    let spec = spec_for(app, app.top.file, cols, cell_pixels());
    let pixmap = render(&mut fonts, &spec);
    pixmap.save_png(path)?;
    Ok(())
}

/// Draws a header: a status dot, the path in a proportional font, counts,
/// and a check mark once the file is reviewed.
#[expect(clippy::too_many_lines, reason = "one header drawn top to bottom")]
fn render(fonts: &mut Fonts, spec: &Spec) -> Pixmap {
    // Draw at twice the cell size when the terminal reports small cells, so
    // high-density screens stay sharp.
    let scale = if spec.cell.1 < 24 { 2.0 } else { 1.0 };
    let cw = f32::from(spec.cell.0) * scale;
    let w_px = (f32::from(spec.cols) * cw).max(1.0);
    let h_px = (f32::from(spec.cell.1) * scale).max(1.0);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "pixel sizes are positive and small"
    )]
    let mut pixmap = Pixmap::new(w_px as u32, h_px as u32).expect("header size is positive");
    let [fg, muted, green, red, amber, header_bg] = spec.colors;
    pixmap.fill(skia(header_bg));
    // A rule along the top edge separates the file from the one above,
    // in place of the blank line text headers get.
    let rule = mix(header_bg, fg, 0.22);
    let rule_h = scale.max((h_px * 0.06).round());
    if let Some(r) = tiny_skia::Rect::from_xywh(0.0, 0.0, w_px, rule_h) {
        pixmap.fill_rect(r, &paint(rule), Transform::identity(), None);
    }
    let status_rgb = match spec.status {
        Status::Added => green,
        Status::Deleted => red,
        Status::Modified => amber,
    };
    // Sized to the cell: text as large as the terminal's own, centred in
    // the space under the rule.
    let mid = f32::midpoint(h_px, rule_h);
    let font = h_px * 0.6;
    let dot_r = h_px * 0.15;
    // A chevron: down while open, right while folded.
    let chevron = h_px * 0.14;
    let cx = cw;
    let mut pb = PathBuilder::new();
    if spec.folded {
        pb.move_to(cx - chevron * 0.5, mid - chevron);
        pb.line_to(cx + chevron * 0.5, mid);
        pb.line_to(cx - chevron * 0.5, mid + chevron);
    } else {
        pb.move_to(cx - chevron, mid - chevron * 0.5);
        pb.line_to(cx, mid + chevron * 0.5);
        pb.line_to(cx + chevron, mid - chevron * 0.5);
    }
    if let Some(path) = pb.finish() {
        let stroke = Stroke {
            width: 1.4 * scale,
            line_cap: tiny_skia::LineCap::Round,
            line_join: tiny_skia::LineJoin::Round,
            ..Stroke::default()
        };
        pixmap.stroke_path(&path, &paint(muted), &stroke, Transform::identity(), None);
    }
    let dot_x = cw * 2.0 + dot_r;
    if let Some(dot) = PathBuilder::from_circle(dot_x, mid, dot_r) {
        pixmap.fill_path(
            &dot,
            &paint(status_rgb),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
    let mut right = w_px - cw;
    if spec.reviewed {
        let size = h_px * 0.42;
        right -= size;
        check(&mut pixmap, right, mid, size, scale, green);
        right -= cw;
    }
    if let Some((a, r)) = spec.counts {
        let removed = format!("−{r}");
        let added = format!("+{a}");
        let quiet = |c| mix(c, header_bg, 0.2);
        let rw = fonts.measure(&removed, font, Weight::NORMAL);
        right -= rw;
        fonts.draw_text(
            &mut pixmap,
            &[(&removed, quiet(red), Weight::NORMAL)],
            right,
            mid,
            font,
        );
        let aw = fonts.measure(&added, font, Weight::NORMAL);
        right -= aw + cw * 0.8;
        fonts.draw_text(
            &mut pixmap,
            &[(&added, quiet(green), Weight::NORMAL)],
            right,
            mid,
            font,
        );
    }
    // Path: directory muted, name bold; the directory is cut first. A
    // rename leads with its old path, given at most a third.
    let mut x0 = dot_x + dot_r + cw * 0.9;
    if let Some(from) = &spec.from {
        let budget = (right - cw - x0) / 3.0;
        let mut from = from.clone();
        while from.chars().count() > 2 && fonts.measure(&from, font, Weight::NORMAL) > budget {
            let cut: String = from.chars().skip(2).collect();
            from = format!("…{}", cut.trim_start_matches('…'));
        }
        let from = format!("{from}  →  ");
        fonts.draw_text(
            &mut pixmap,
            &[(&from, muted, Weight::NORMAL)],
            x0,
            mid,
            font,
        );
        x0 += fonts.measure(&from, font, Weight::NORMAL);
    }
    let note = spec.note.as_ref().map(|n| format!("   {n}"));
    let note_w = note
        .as_ref()
        .map_or(0.0, |n| fonts.measure(n, font * 0.9, Weight::NORMAL));
    let avail = (right - cw - x0 - note_w).max(0.0);
    let (dir, name) = spec
        .path
        .rsplit_once('/')
        .map_or(("", spec.path.as_str()), |(d, n)| (d, n));
    let mut dir = if dir.is_empty() {
        String::new()
    } else {
        format!("{dir}/")
    };
    let name_w = fonts.measure(name, font * 1.05, Weight::SEMIBOLD);
    while !dir.is_empty() && fonts.measure(&dir, font, Weight::NORMAL) + name_w > avail {
        let cut: String = dir.chars().skip(2).collect();
        dir = format!("…{}", cut.trim_start_matches('…'));
        if dir.chars().count() <= 2 {
            dir.clear();
        }
    }
    let dw = fonts.measure(&dir, font, Weight::NORMAL);
    fonts.draw_text(&mut pixmap, &[(&dir, muted, Weight::NORMAL)], x0, mid, font);
    let name_color = if spec.reviewed { muted } else { fg };
    fonts.draw_text(
        &mut pixmap,
        &[(name, name_color, Weight::SEMIBOLD)],
        x0 + dw,
        mid,
        font * 1.05,
    );
    if let Some(note) = &note {
        fonts.draw_text(
            &mut pixmap,
            &[(note, muted, Weight::NORMAL)],
            x0 + dw + name_w,
            mid,
            font * 0.9,
        );
    }
    pixmap
}

/// A check mark `size` wide starting at `x`, centred on `mid`.
fn check(pixmap: &mut Pixmap, x: f32, mid: f32, size: f32, scale: f32, color: Rgb) {
    let stroke = Stroke {
        width: 1.6 * scale,
        line_cap: tiny_skia::LineCap::Round,
        line_join: tiny_skia::LineJoin::Round,
        ..Stroke::default()
    };
    let mut pb = PathBuilder::new();
    pb.move_to(x, mid);
    pb.line_to(x + size * 0.35, mid + size * 0.32);
    pb.line_to(x + size, mid - size * 0.38);
    if let Some(path) = pb.finish() {
        pixmap.stroke_path(&path, &paint(color), &stroke, Transform::identity(), None);
    }
}

#[cfg(test)]
mod tests {
    use dots_tui::kitty::placeholder;
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;
    use ratatui::style::Color;

    use super::*;
    use crate::app::fixture::app_with;

    fn spec(path: &str) -> Spec {
        Spec {
            path: path.into(),
            from: None,
            note: None,
            folded: false,
            status: Status::Modified,
            counts: Some((1, 2)),
            reviewed: false,
            cols: 40,
            colors: [(0, 0, 0); 6],
            cell: (10, 20),
        }
    }

    fn pixmap(_: &Spec) -> Pixmap {
        Pixmap::new(4, 2).expect("pixmap")
    }

    #[test]
    fn a_new_theme_cell_size_or_width_draws_a_new_image() {
        let mut images = ImageCache::default();
        let mut out = String::new();
        let base = spec("a.rs");
        let themed = Spec {
            colors: [(255, 255, 255); 6],
            ..base.clone()
        };
        let finer = Spec {
            cell: (20, 40),
            ..base.clone()
        };
        let wider = Spec {
            cols: 80,
            ..base.clone()
        };
        let ids: Vec<u32> = [&base, &themed, &finer, &wider]
            .into_iter()
            .map(|s| images.get(s, s.cols, 1, &mut out, pixmap))
            .collect();
        assert_eq!(ids, [1, 2, 3, 4]);
    }

    #[test]
    fn a_header_with_an_image_is_drawn_only_as_placeholders() {
        let mut app = app_with(&[("a.rs", "a\n", "b\n"), ("b.rs", "x\n", "y\n")]);
        app.settings.headers = crate::app::Headers::Images;
        app.relayout();
        app.header_images.insert(0, 0x0001_0203);
        let mut terminal = Terminal::new(TestBackend::new(100, 12)).expect("terminal");
        terminal
            .draw(|f| crate::ui::draw(f, &mut app))
            .expect("draw");
        let buf = terminal.backend().buffer();
        let diff = app.areas.diff;
        let cell = &buf[(diff.x + 3, diff.y)];
        assert_eq!(Some(cell.symbol().to_owned()), placeholder(0, 3));
        assert_eq!(cell.fg, Color::Rgb(1, 2, 3));
        let text = dots_tui::shot::dump(buf, false);
        assert_eq!(
            text.matches("a.rs").count(),
            1,
            "only the sidebar names a.rs:\n{text}"
        );
        assert_eq!(
            text.matches("b.rs").count(),
            2,
            "b.rs has no image:\n{text}"
        );
    }
}
