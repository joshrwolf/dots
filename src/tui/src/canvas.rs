//! Bundled typography (`Inter` and `JetBrains Mono`) and a 2D vector
//! [`Canvas`] over `tiny-skia` + `cosmic-text` for drawing crisp Kitty
//! graphics widgets identically on every host.

use std::sync::Arc;

pub use cosmic_text::{
    self, Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, Weight, fontdb,
};
pub use tiny_skia::{
    self, FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, Stroke, Transform,
};

use crate::theme::Rgb;

/// The fonts built into the library. Pictures draw only with these, so
/// they look the same on every host, including hosts without system fonts.
const FONTS: [&[u8]; 4] = [
    include_bytes!("../fonts/Inter-Regular.ttf"),
    include_bytes!("../fonts/Inter-SemiBold.ttf"),
    include_bytes!("../fonts/JetBrainsMono-Regular.ttf"),
    include_bytes!("../fonts/JetBrainsMono-Bold.ttf"),
];
const SANS_SERIF: &str = "Inter";
const MONOSPACE: &str = "JetBrains Mono";

/// A font system holding only the bundled sans-serif and monospace faces.
pub fn font_system() -> FontSystem {
    let mut db = fontdb::Database::new();
    for data in FONTS {
        db.load_font_source(fontdb::Source::Binary(Arc::new(data)));
    }
    db.set_sans_serif_family(SANS_SERIF);
    db.set_monospace_family(MONOSPACE);
    // The locale only orders system fallback fonts, which this system has none of.
    FontSystem::new_with_locale_and_db("en-US".to_owned(), db)
}

/// Reusable font system and glyph cache for drawing pixel widgets.
pub struct Fonts {
    pub system: FontSystem,
    pub cache: SwashCache,
}

impl std::fmt::Debug for Fonts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Fonts").finish_non_exhaustive()
    }
}

impl Default for Fonts {
    fn default() -> Self {
        Self::new()
    }
}

impl Fonts {
    pub fn new() -> Self {
        Self {
            system: font_system(),
            cache: SwashCache::new(),
        }
    }

    fn shape(
        &mut self,
        family: Family<'static>,
        spans: &[(&str, Rgb, Weight)],
        size: f32,
    ) -> Buffer {
        let mut buffer = Buffer::new(&mut self.system, Metrics::new(size, size * 1.25));
        buffer.set_size(None, None);
        let spans = spans.iter().map(|(t, c, w)| {
            (
                *t,
                Attrs::new().family(family).weight(*w).color(text_color(*c)),
            )
        });
        buffer.set_rich_text(spans, &Attrs::new().family(family), Shaping::Advanced, None);
        buffer.shape_until_scroll(&mut self.system, false);
        buffer
    }

    /// Width of `text` in pixels when drawn in sans-serif at `size` and `weight`.
    pub fn measure(&mut self, text: &str, size: f32, weight: Weight) -> f32 {
        self.measure_family(Family::SansSerif, text, size, weight)
    }

    /// Width of `text` in pixels when drawn in `family` at `size` and `weight`.
    pub fn measure_family(
        &mut self,
        family: Family<'static>,
        text: &str,
        size: f32,
        weight: Weight,
    ) -> f32 {
        if text.is_empty() {
            return 0.0;
        }
        let b = self.shape(family, &[(text, (0, 0, 0), weight)], size);
        b.layout_runs().map(|r| r.line_w).fold(0.0, f32::max)
    }

    /// Draws sans-serif spans with their vertical centre at `mid`, blending
    /// glyph coverage over the opaque background.
    pub fn draw_text(
        &mut self,
        pixmap: &mut Pixmap,
        spans: &[(&str, Rgb, Weight)],
        x: f32,
        mid: f32,
        size: f32,
    ) {
        self.draw_text_family(Family::SansSerif, pixmap, spans, x, mid, size);
    }

    /// Draws `family` spans with their vertical centre at `mid`, blending
    /// glyph coverage over the opaque background.
    #[expect(clippy::many_single_char_names, reason = "glyph coordinates")]
    pub fn draw_text_family(
        &mut self,
        family: Family<'static>,
        pixmap: &mut Pixmap,
        spans: &[(&str, Rgb, Weight)],
        x: f32,
        mid: f32,
        size: f32,
    ) {
        let mut b = self.shape(family, spans, size);
        let line_h = size * 1.25;
        let top = mid - line_h / 2.0;
        let (w, h) = (pixmap.width(), pixmap.height());
        let data = pixmap.data_mut();
        b.draw(
            &mut self.system,
            &mut self.cache,
            text_color((0, 0, 0)),
            |gx, gy, gw, gh, color| {
                let a = u32::from(color.a());
                if a == 0 {
                    return;
                }
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "glyph positions are within the pixmap"
                )]
                let (ox, oy) = (x as i32 + gx, top as i32 + gy);
                for yy in oy..oy + i32::try_from(gh).unwrap_or(0) {
                    for xx in ox..ox + i32::try_from(gw).unwrap_or(0) {
                        let (Ok(ux), Ok(uy)) = (u32::try_from(xx), u32::try_from(yy)) else {
                            continue;
                        };
                        if ux >= w || uy >= h {
                            continue;
                        }
                        let i = ((uy * w + ux) * 4) as usize;
                        let blend = |d: u8, s: u8| {
                            u8::try_from((u32::from(s) * a + u32::from(d) * (255 - a)) / 255)
                                .unwrap_or(255)
                        };
                        data[i] = blend(data[i], color.r());
                        data[i + 1] = blend(data[i + 1], color.g());
                        data[i + 2] = blend(data[i + 2], color.b());
                        data[i + 3] = 255;
                    }
                }
            },
        );
    }
}

/// An RGBA pixel surface sized to a terminal cell grid, with `HiDPI` scaling
/// and anti-aliased vector primitives for Kitty-graphics widgets.
pub struct Canvas {
    pixmap: Pixmap,
    /// Pixel scale (`2.0` when cells are < 24px tall so `HiDPI` stays sharp).
    pub scale: f32,
    /// Scaled cell width in pixels.
    pub cell_w: f32,
    /// Scaled cell height in pixels.
    pub cell_h: f32,
    /// Surface width in pixels.
    pub width: f32,
    /// Surface height in pixels.
    pub height: f32,
}

impl std::fmt::Debug for Canvas {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Canvas")
            .field("width", &self.width)
            .field("height", &self.height)
            .field("scale", &self.scale)
            .finish_non_exhaustive()
    }
}

impl Canvas {
    /// Creates a canvas covering `cols × rows` terminal cells of `cell` pixels.
    ///
    /// # Panics
    ///
    /// Panics if the resulting pixel dimensions exceed `tiny_skia::Pixmap`'s limits.
    #[must_use]
    pub fn for_cells(cols: u16, rows: u16, cell: (u16, u16)) -> Self {
        let scale = if cell.1 < 24 { 2.0 } else { 1.0 };
        let cell_w = f32::from(cell.0.max(1)) * scale;
        let cell_h = f32::from(cell.1.max(1)) * scale;
        let width = (f32::from(cols.max(1)) * cell_w).max(1.0);
        let height = (f32::from(rows.max(1)) * cell_h).max(1.0);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "pixel sizes are positive and bounded by terminal dimensions"
        )]
        let pixmap = Pixmap::new(width as u32, height as u32).expect("canvas size is positive");
        Self {
            pixmap,
            scale,
            cell_w,
            cell_h,
            width,
            height,
        }
    }

    pub fn fill(&mut self, color: Rgb) {
        self.pixmap.fill(skia(color));
    }

    pub fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: Rgb) {
        if let Some(r) = tiny_skia::Rect::from_xywh(x, y, w, h) {
            self.pixmap
                .fill_rect(r, &paint(color), Transform::identity(), None);
        }
    }

    /// Draws an anti-aliased filled rounded rectangle.
    pub fn rounded_rect(&mut self, x: f32, y: f32, w: f32, h: f32, radius: f32, color: Rgb) {
        if let Some(path) = rounded_rect_path(x, y, w, h, radius) {
            self.pixmap.fill_path(
                &path,
                &paint(color),
                FillRule::Winding,
                Transform::identity(),
                None,
            );
        }
    }

    /// Draws an anti-aliased rounded rectangle outline.
    #[expect(
        clippy::too_many_arguments,
        reason = "explicit rectangle geometry and stroke style"
    )]
    pub fn rounded_rect_stroke(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        stroke_width: f32,
        color: Rgb,
    ) {
        if let Some(path) = rounded_rect_path(x, y, w, h, radius) {
            let stroke = Stroke {
                width: stroke_width,
                ..Stroke::default()
            };
            self.pixmap
                .stroke_path(&path, &paint(color), &stroke, Transform::identity(), None);
        }
    }

    pub fn circle(&mut self, cx: f32, cy: f32, radius: f32, color: Rgb) {
        if let Some(dot) = PathBuilder::from_circle(cx, cy, radius) {
            self.pixmap.fill_path(
                &dot,
                &paint(color),
                FillRule::Winding,
                Transform::identity(),
                None,
            );
        }
    }

    /// Draws a horizontal rule of `thickness` pixels at `(x, y)` spanning `w`.
    pub fn hline(&mut self, x: f32, y: f32, w: f32, thickness: f32, color: Rgb) {
        self.rect(x, y, w, thickness, color);
    }

    /// Draws a vertical rule of `thickness` pixels at `(x, y)` spanning `h`.
    pub fn vline(&mut self, x: f32, y: f32, h: f32, thickness: f32, color: Rgb) {
        self.rect(x, y, thickness, h, color);
    }

    /// Draws a right-pointing (collapsed) or down-pointing (expanded) chevron.
    pub fn chevron(&mut self, cx: f32, mid: f32, size: f32, right: bool, color: Rgb) {
        let mut pb = PathBuilder::new();
        if right {
            pb.move_to(cx - size * 0.5, mid - size);
            pb.line_to(cx + size * 0.5, mid);
            pb.line_to(cx - size * 0.5, mid + size);
        } else {
            pb.move_to(cx - size, mid - size * 0.5);
            pb.line_to(cx, mid + size * 0.5);
            pb.line_to(cx + size, mid - size * 0.5);
        }
        if let Some(path) = pb.finish() {
            let stroke = Stroke {
                width: 1.4 * self.scale,
                line_cap: LineCap::Round,
                line_join: LineJoin::Round,
                ..Stroke::default()
            };
            self.pixmap
                .stroke_path(&path, &paint(color), &stroke, Transform::identity(), None);
        }
    }

    /// Draws a check mark `size` wide starting at `x`, centred on `mid`.
    pub fn check(&mut self, x: f32, mid: f32, size: f32, color: Rgb) {
        let stroke = Stroke {
            width: 1.6 * self.scale,
            line_cap: LineCap::Round,
            line_join: LineJoin::Round,
            ..Stroke::default()
        };
        let mut pb = PathBuilder::new();
        pb.move_to(x, mid);
        pb.line_to(x + size * 0.35, mid + size * 0.32);
        pb.line_to(x + size, mid - size * 0.38);
        if let Some(path) = pb.finish() {
            self.pixmap
                .stroke_path(&path, &paint(color), &stroke, Transform::identity(), None);
        }
    }

    /// Draws sans-serif spans centred vertically on `mid`.
    pub fn text(
        &mut self,
        fonts: &mut Fonts,
        spans: &[(&str, Rgb, Weight)],
        x: f32,
        mid: f32,
        size: f32,
    ) {
        fonts.draw_text(&mut self.pixmap, spans, x, mid, size);
    }

    /// Draws monospace spans centred vertically on `mid`.
    pub fn mono(
        &mut self,
        fonts: &mut Fonts,
        spans: &[(&str, Rgb, Weight)],
        x: f32,
        mid: f32,
        size: f32,
    ) {
        fonts.draw_text_family(Family::Monospace, &mut self.pixmap, spans, x, mid, size);
    }

    /// Draws a rounded pill badge centred vertically on `mid` and returns its
    /// total width in pixels.
    #[expect(
        clippy::too_many_arguments,
        reason = "explicit badge geometry and colours"
    )]
    pub fn pill(
        &mut self,
        fonts: &mut Fonts,
        x: f32,
        mid: f32,
        label: &str,
        font_size: f32,
        weight: Weight,
        fg: Rgb,
        bg: Rgb,
        pad_x: f32,
        pad_y: f32,
    ) -> f32 {
        let tw = fonts.measure(label, font_size, weight);
        let w = tw + pad_x * 2.0;
        let h = font_size + pad_y * 2.0;
        self.rounded_rect(x, mid - h / 2.0, w, h, h / 2.0, bg);
        self.text(fonts, &[(label, fg, weight)], x + pad_x, mid, font_size);
        w
    }

    pub fn pixmap_mut(&mut self) -> &mut Pixmap {
        &mut self.pixmap
    }

    #[must_use]
    pub fn into_pixmap(self) -> Pixmap {
        self.pixmap
    }
}

fn rounded_rect_path(x: f32, y: f32, w: f32, h: f32, radius: f32) -> Option<tiny_skia::Path> {
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let rad = radius.clamp(0.0, (w / 2.0).min(h / 2.0));
    if rad <= 0.0 {
        return tiny_skia::Rect::from_xywh(x, y, w, h).map(PathBuilder::from_rect);
    }
    // Cubic Bézier approximation of a 90° circular arc: 4/3 * (sqrt(2) - 1).
    let ctrl = rad * 0.552_284_8;
    let (x1, y1) = (x + w, y + h);
    let mut pb = PathBuilder::new();
    pb.move_to(x + rad, y);
    pb.line_to(x1 - rad, y);
    pb.cubic_to(x1 - rad + ctrl, y, x1, y + rad - ctrl, x1, y + rad);
    pb.line_to(x1, y1 - rad);
    pb.cubic_to(x1, y1 - rad + ctrl, x1 - rad + ctrl, y1, x1 - rad, y1);
    pb.line_to(x + rad, y1);
    pb.cubic_to(x + rad - ctrl, y1, x, y1 - rad + ctrl, x, y1 - rad);
    pb.line_to(x, y + rad);
    pb.cubic_to(x, y + rad - ctrl, x + rad - ctrl, y, x + rad, y);
    pb.close();
    pb.finish()
}

pub fn skia(c: Rgb) -> tiny_skia::Color {
    tiny_skia::Color::from_rgba8(c.0, c.1, c.2, 255)
}

pub fn text_color(c: Rgb) -> cosmic_text::Color {
    cosmic_text::Color::rgb(c.0, c.1, c.2)
}

pub fn paint(c: Rgb) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color(skia(c));
    p.anti_alias = true;
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_fonts_cover_sans_and_mono_weights() {
        let fonts = font_system();
        for (family, weight) in [
            (Family::SansSerif, Weight::NORMAL),
            (Family::SansSerif, Weight::SEMIBOLD),
            (Family::Monospace, Weight::NORMAL),
            (Family::Monospace, Weight::BOLD),
        ] {
            let query = fontdb::Query {
                families: &[family],
                weight,
                ..fontdb::Query::default()
            };
            let got = fonts
                .db()
                .query(&query)
                .and_then(|id| fonts.db().face(id))
                .map(|face| face.weight);
            assert_eq!(got, Some(weight), "{family:?} at {weight:?}");
        }
        let width = Fonts::new().measure("src/a.rs", 12.0, Weight::SEMIBOLD);
        assert!(width > 0.0, "text measures {width}");
    }

    #[test]
    fn canvas_draws_primitives_and_pills() {
        let mut fonts = Fonts::new();
        let mut c = Canvas::for_cells(20, 2, (10, 20));
        assert!((c.scale - 2.0).abs() < f32::EPSILON);
        c.fill((255, 255, 255));
        c.rounded_rect(4.0, 4.0, 40.0, 24.0, 6.0, (240, 240, 240));
        c.rounded_rect_stroke(4.0, 4.0, 40.0, 24.0, 6.0, 2.0, (180, 180, 180));
        let pw = c.pill(
            &mut fonts,
            60.0,
            20.0,
            "+12",
            18.0,
            Weight::SEMIBOLD,
            (26, 127, 55),
            (220, 245, 225),
            8.0,
            4.0,
        );
        assert!(pw > 16.0);
        let pm = c.into_pixmap();
        assert_eq!((pm.width(), pm.height()), (400, 80));
    }
}
