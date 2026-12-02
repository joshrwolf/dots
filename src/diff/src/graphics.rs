//! File headers drawn as kitty graphics images through Unicode
//! placeholders, in terminals that answer the graphics query.

use dots_tui::canvas::{Canvas, Fonts, Pixmap, Weight};
use dots_tui::kitty::{ImageCache, MAX_CELLS};
use dots_tui::terminal::cell_pixels;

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

/// One sidebar branch header image's content; equal specs share an image.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct BranchSpec {
    branch: String,
    cols: u16,
    /// Foreground and background.
    colors: [Rgb; 2],
    cell: (u16, u16),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Key {
    Header(Spec),
    Branch(BranchSpec),
}

pub(crate) struct Graphics {
    fonts: Fonts,
    images: ImageCache<Key>,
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
    /// `app.header_images` and `app.branch_image`. Returns what to send the
    /// terminal before the frame: images it has not seen, and deletions of
    /// old ones.
    pub(crate) fn prepare(&mut self, app: &mut App) -> String {
        app.header_images.clear();
        app.branch_image = None;
        let mut out = String::new();
        let fonts = &mut self.fonts;
        self.images.begin();
        let cell = cell_pixels();
        let sidebar_cols = if app.areas.files.width > 1 {
            app.areas.files.width - 1
        } else if app.drawer && app.areas.diff.width > 0 {
            app.areas.diff.width
        } else {
            0
        };
        if sidebar_cols > 0 {
            let cols = sidebar_cols.min(MAX_CELLS);
            let p = &app.palette.rgb;
            let spec = BranchSpec {
                branch: app.repo.worktrees[app.current].branch.clone(),
                cols,
                colors: [p.fg, p.header_bg],
                cell,
            };
            let id = self.images.get(&Key::Branch(spec), cols, 2, &mut out, |k| {
                let Key::Branch(spec) = k else {
                    unreachable!("branch key")
                };
                render_branch(fonts, spec)
            });
            app.branch_image = Some(id);
        }
        let cols = app.areas.diff.width.min(MAX_CELLS);
        for file in shown_headers(app) {
            let spec = spec_for(app, file, cols, cell);
            let id = self.images.get(&Key::Header(spec), cols, 2, &mut out, |k| {
                let Key::Header(spec) = k else {
                    unreachable!("header key")
                };
                render(fonts, spec)
            });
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

/// Draws a two-row sidebar branch header matching the diff file headers'
/// hairlines, background and typography.
fn render_branch(fonts: &mut Fonts, spec: &BranchSpec) -> Pixmap {
    let mut canvas = Canvas::for_cells(spec.cols, 2, spec.cell);
    let [fg, header_bg] = spec.colors;
    canvas.fill(header_bg);
    let top_rule = mix(header_bg, fg, 0.18);
    let bottom_rule = mix(header_bg, fg, 0.10);
    let rule_h = (1.5 * canvas.scale).round().max(1.0);
    let bottom_h = canvas.scale.round().max(1.0);
    canvas.hline(0.0, 0.0, canvas.width, rule_h, top_rule);
    canvas.hline(
        0.0,
        canvas.height - bottom_h,
        canvas.width,
        bottom_h,
        bottom_rule,
    );
    let cw = canvas.cell_w;
    let ch = canvas.cell_h;
    let mid = f32::midpoint(rule_h, canvas.height - bottom_h);
    let font = ch * 0.86;
    let x0 = cw;
    let avail = (canvas.width - cw * 2.0).max(0.0);
    let mut label = spec.branch.clone();
    while label.chars().count() > 2 && fonts.measure(&label, font, Weight::SEMIBOLD) > avail {
        label.pop();
        let trimmed = label.trim_end_matches('…').to_owned();
        label = format!("{trimmed}…");
        if label.chars().count() <= 2 {
            break;
        }
    }
    canvas.text(fonts, &[(&label, fg, Weight::SEMIBOLD)], x0, mid, font);
    canvas.into_pixmap()
}

/// Draws a two-row file header: top and bottom hairlines, a chevron and
/// status dot, the path in a prominent proportional font, a subtle author
/// note, pill badges for non-zero counts, and a check mark once reviewed.
#[expect(clippy::too_many_lines, reason = "one header drawn top to bottom")]
fn render(fonts: &mut Fonts, spec: &Spec) -> Pixmap {
    let mut canvas = Canvas::for_cells(spec.cols, 2, spec.cell);
    let [fg, muted, green, red, amber, header_bg] = spec.colors;
    canvas.fill(header_bg);
    // Crisp top and bottom hairlines frame the header cleanly between the
    // spacer above and the diff content below.
    let top_rule = mix(header_bg, fg, 0.18);
    let bottom_rule = mix(header_bg, fg, 0.10);
    let rule_h = (1.5 * canvas.scale).round().max(1.0);
    let bottom_h = canvas.scale.round().max(1.0);
    canvas.hline(0.0, 0.0, canvas.width, rule_h, top_rule);
    canvas.hline(
        0.0,
        canvas.height - bottom_h,
        canvas.width,
        bottom_h,
        bottom_rule,
    );
    let status_rgb = match spec.status {
        Status::Added => green,
        Status::Deleted => red,
        Status::Modified => amber,
    };
    let cw = canvas.cell_w;
    let ch = canvas.cell_h;
    let mid = f32::midpoint(rule_h, canvas.height - bottom_h);
    // Sized larger than the terminal's code cells so the file header leads
    // the visual hierarchy.
    let font = ch * 0.78;
    let name_font = ch * 0.86;
    let badge_font = ch * 0.66;
    let dot_r = ch * 0.19;
    canvas.chevron(cw * 1.1, mid, ch * 0.16, spec.folded, muted);
    let dot_x = cw * 2.4 + dot_r;
    canvas.circle(dot_x, mid, dot_r, status_rgb);
    let mut right = canvas.width - cw * 1.2;
    let check_size = ch * 0.48;
    right -= check_size;
    let check_color = if spec.reviewed {
        green
    } else {
        mix(header_bg, fg, 0.22)
    };
    canvas.check(right, mid, check_size, check_color);
    right -= cw * 1.1;
    if let Some((a, r)) = spec.counts {
        let pad_x = cw * 0.55;
        let pad_y = ch * 0.16;
        if r > 0 {
            let removed = format!("−{r}");
            let pill_w = fonts.measure(&removed, badge_font, Weight::SEMIBOLD) + pad_x * 2.0;
            right -= pill_w;
            canvas.pill(
                fonts,
                right,
                mid,
                &removed,
                badge_font,
                Weight::SEMIBOLD,
                red,
                mix(header_bg, red, 0.14),
                pad_x,
                pad_y,
            );
            if a > 0 {
                right -= cw * 0.5;
            }
        }
        if a > 0 {
            let added = format!("+{a}");
            let pill_w = fonts.measure(&added, badge_font, Weight::SEMIBOLD) + pad_x * 2.0;
            right -= pill_w;
            canvas.pill(
                fonts,
                right,
                mid,
                &added,
                badge_font,
                Weight::SEMIBOLD,
                green,
                mix(header_bg, green, 0.14),
                pad_x,
                pad_y,
            );
        }
    }
    // Path: directory muted, name semibold; the directory is cut first. A
    // rename leads with its old path, given at most a third.
    let mut x0 = dot_x + dot_r + cw * 1.0;
    if let Some(from) = &spec.from {
        let budget = (right - cw - x0) / 3.0;
        let mut from = from.clone();
        while from.chars().count() > 2 && fonts.measure(&from, font, Weight::NORMAL) > budget {
            let cut: String = from.chars().skip(2).collect();
            from = format!("…{}", cut.trim_start_matches('…'));
        }
        let from = format!("{from}  →  ");
        canvas.text(fonts, &[(&from, muted, Weight::NORMAL)], x0, mid, font);
        x0 += fonts.measure(&from, font, Weight::NORMAL);
    }
    let (dir, name) = spec
        .path
        .rsplit_once('/')
        .map_or(("", spec.path.as_str()), |(d, n)| (d, n));
    let mut dir = if dir.is_empty() {
        String::new()
    } else {
        format!("{dir}/")
    };
    let name_w = fonts.measure(name, name_font, Weight::SEMIBOLD);
    let note_pad_x = cw * 0.5;
    let note_pad_y = ch * 0.14;
    let note_needed = spec.note.as_deref().map_or(0.0, |n| {
        cw * 1.0 + fonts.measure(n, badge_font, Weight::NORMAL) + note_pad_x * 2.0
    });
    // Only reserve room for the author pill if the filename + pill actually fit.
    let show_note = spec.note.is_some() && x0 + name_w + note_needed <= right - cw * 0.5;
    let note_w = if show_note { note_needed } else { 0.0 };
    let avail = (right - cw - x0 - note_w).max(0.0);
    while !dir.is_empty() && fonts.measure(&dir, font, Weight::NORMAL) + name_w > avail {
        let cut: String = dir.chars().skip(2).collect();
        dir = format!("…{}", cut.trim_start_matches('…'));
        if dir.chars().count() <= 2 {
            dir.clear();
        }
    }
    let dw = fonts.measure(&dir, font, Weight::NORMAL);
    canvas.text(fonts, &[(&dir, muted, Weight::NORMAL)], x0, mid, font);
    let name_color = if spec.reviewed { muted } else { fg };
    canvas.text(
        fonts,
        &[(name, name_color, Weight::SEMIBOLD)],
        x0 + dw,
        mid,
        name_font,
    );
    if show_note && let Some(note) = &spec.note {
        let nx = x0 + dw + name_w + cw * 1.0;
        let pill_w = fonts.measure(note, badge_font, Weight::NORMAL) + note_pad_x * 2.0;
        if nx + pill_w <= right - cw * 0.5 {
            canvas.pill(
                fonts,
                nx,
                mid,
                note,
                badge_font,
                Weight::NORMAL,
                muted,
                mix(header_bg, fg, 0.06),
                note_pad_x,
                note_pad_y,
            );
        }
    }
    canvas.into_pixmap()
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
