//! Kitty graphics protocol over Unicode placeholders (`U+10EEEE`), with
//! zlib-compressed virtual placements and a frame-based LRU cache bounded
//! for Rex's per-pane image budget.

use std::collections::HashMap;
use std::hash::Hash;
use std::io::Write as _;

use base64::Engine as _;
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use tiny_skia::Pixmap;

/// Asks whether the terminal takes kitty graphics: a one-pixel query that
/// stores nothing. A terminal that does answers with [`QUERY_REPLY`] before
/// its device attributes; others answer only those.
pub const QUERY: &str = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";
/// How a reply to [`QUERY`] starts, after its `ESC _`.
pub const QUERY_REPLY: &[u8] = b"Gi=31;";

/// The character a placeholder cell holds.
const PLACEHOLDER: char = '\u{10EEEE}';

/// The combining marks that number a placeholder cell's row and column
/// in its image, in order, as the kitty graphics protocol lists them.
const DIACRITICS: [char; 297] = [
    '\u{0305}',
    '\u{030D}',
    '\u{030E}',
    '\u{0310}',
    '\u{0312}',
    '\u{033D}',
    '\u{033E}',
    '\u{033F}',
    '\u{0346}',
    '\u{034A}',
    '\u{034B}',
    '\u{034C}',
    '\u{0350}',
    '\u{0351}',
    '\u{0352}',
    '\u{0357}',
    '\u{035B}',
    '\u{0363}',
    '\u{0364}',
    '\u{0365}',
    '\u{0366}',
    '\u{0367}',
    '\u{0368}',
    '\u{0369}',
    '\u{036A}',
    '\u{036B}',
    '\u{036C}',
    '\u{036D}',
    '\u{036E}',
    '\u{036F}',
    '\u{0483}',
    '\u{0484}',
    '\u{0485}',
    '\u{0486}',
    '\u{0487}',
    '\u{0592}',
    '\u{0593}',
    '\u{0594}',
    '\u{0595}',
    '\u{0597}',
    '\u{0598}',
    '\u{0599}',
    '\u{059C}',
    '\u{059D}',
    '\u{059E}',
    '\u{059F}',
    '\u{05A0}',
    '\u{05A1}',
    '\u{05A8}',
    '\u{05A9}',
    '\u{05AB}',
    '\u{05AC}',
    '\u{05AF}',
    '\u{05C4}',
    '\u{0610}',
    '\u{0611}',
    '\u{0612}',
    '\u{0613}',
    '\u{0614}',
    '\u{0615}',
    '\u{0616}',
    '\u{0617}',
    '\u{0657}',
    '\u{0658}',
    '\u{0659}',
    '\u{065A}',
    '\u{065B}',
    '\u{065D}',
    '\u{065E}',
    '\u{06D6}',
    '\u{06D7}',
    '\u{06D8}',
    '\u{06D9}',
    '\u{06DA}',
    '\u{06DB}',
    '\u{06DC}',
    '\u{06DF}',
    '\u{06E0}',
    '\u{06E1}',
    '\u{06E2}',
    '\u{06E4}',
    '\u{06E7}',
    '\u{06E8}',
    '\u{06EB}',
    '\u{06EC}',
    '\u{0730}',
    '\u{0732}',
    '\u{0733}',
    '\u{0735}',
    '\u{0736}',
    '\u{073A}',
    '\u{073D}',
    '\u{073F}',
    '\u{0740}',
    '\u{0741}',
    '\u{0743}',
    '\u{0745}',
    '\u{0747}',
    '\u{0749}',
    '\u{074A}',
    '\u{07EB}',
    '\u{07EC}',
    '\u{07ED}',
    '\u{07EE}',
    '\u{07EF}',
    '\u{07F0}',
    '\u{07F1}',
    '\u{07F3}',
    '\u{0816}',
    '\u{0817}',
    '\u{0818}',
    '\u{0819}',
    '\u{081B}',
    '\u{081C}',
    '\u{081D}',
    '\u{081E}',
    '\u{081F}',
    '\u{0820}',
    '\u{0821}',
    '\u{0822}',
    '\u{0823}',
    '\u{0825}',
    '\u{0826}',
    '\u{0827}',
    '\u{0829}',
    '\u{082A}',
    '\u{082B}',
    '\u{082C}',
    '\u{082D}',
    '\u{0951}',
    '\u{0953}',
    '\u{0954}',
    '\u{0F82}',
    '\u{0F83}',
    '\u{0F86}',
    '\u{0F87}',
    '\u{135D}',
    '\u{135E}',
    '\u{135F}',
    '\u{17DD}',
    '\u{193A}',
    '\u{1A17}',
    '\u{1A75}',
    '\u{1A76}',
    '\u{1A77}',
    '\u{1A78}',
    '\u{1A79}',
    '\u{1A7A}',
    '\u{1A7B}',
    '\u{1A7C}',
    '\u{1B6B}',
    '\u{1B6D}',
    '\u{1B6E}',
    '\u{1B6F}',
    '\u{1B70}',
    '\u{1B71}',
    '\u{1B72}',
    '\u{1B73}',
    '\u{1CD0}',
    '\u{1CD1}',
    '\u{1CD2}',
    '\u{1CDA}',
    '\u{1CDB}',
    '\u{1CE0}',
    '\u{1DC0}',
    '\u{1DC1}',
    '\u{1DC3}',
    '\u{1DC4}',
    '\u{1DC5}',
    '\u{1DC6}',
    '\u{1DC7}',
    '\u{1DC8}',
    '\u{1DC9}',
    '\u{1DCB}',
    '\u{1DCC}',
    '\u{1DD1}',
    '\u{1DD2}',
    '\u{1DD3}',
    '\u{1DD4}',
    '\u{1DD5}',
    '\u{1DD6}',
    '\u{1DD7}',
    '\u{1DD8}',
    '\u{1DD9}',
    '\u{1DDA}',
    '\u{1DDB}',
    '\u{1DDC}',
    '\u{1DDD}',
    '\u{1DDE}',
    '\u{1DDF}',
    '\u{1DE0}',
    '\u{1DE1}',
    '\u{1DE2}',
    '\u{1DE3}',
    '\u{1DE4}',
    '\u{1DE5}',
    '\u{1DE6}',
    '\u{1DFE}',
    '\u{20D0}',
    '\u{20D1}',
    '\u{20D4}',
    '\u{20D5}',
    '\u{20D6}',
    '\u{20D7}',
    '\u{20DB}',
    '\u{20DC}',
    '\u{20E1}',
    '\u{20E7}',
    '\u{20E9}',
    '\u{20F0}',
    '\u{2CEF}',
    '\u{2CF0}',
    '\u{2CF1}',
    '\u{2DE0}',
    '\u{2DE1}',
    '\u{2DE2}',
    '\u{2DE3}',
    '\u{2DE4}',
    '\u{2DE5}',
    '\u{2DE6}',
    '\u{2DE7}',
    '\u{2DE8}',
    '\u{2DE9}',
    '\u{2DEA}',
    '\u{2DEB}',
    '\u{2DEC}',
    '\u{2DED}',
    '\u{2DEE}',
    '\u{2DEF}',
    '\u{2DF0}',
    '\u{2DF1}',
    '\u{2DF2}',
    '\u{2DF3}',
    '\u{2DF4}',
    '\u{2DF5}',
    '\u{2DF6}',
    '\u{2DF7}',
    '\u{2DF8}',
    '\u{2DF9}',
    '\u{2DFA}',
    '\u{2DFB}',
    '\u{2DFC}',
    '\u{2DFD}',
    '\u{2DFE}',
    '\u{2DFF}',
    '\u{A66F}',
    '\u{A67C}',
    '\u{A67D}',
    '\u{A6F0}',
    '\u{A6F1}',
    '\u{A8E0}',
    '\u{A8E1}',
    '\u{A8E2}',
    '\u{A8E3}',
    '\u{A8E4}',
    '\u{A8E5}',
    '\u{A8E6}',
    '\u{A8E7}',
    '\u{A8E8}',
    '\u{A8E9}',
    '\u{A8EA}',
    '\u{A8EB}',
    '\u{A8EC}',
    '\u{A8ED}',
    '\u{A8EE}',
    '\u{A8EF}',
    '\u{A8F0}',
    '\u{A8F1}',
    '\u{AAB0}',
    '\u{AAB2}',
    '\u{AAB3}',
    '\u{AAB7}',
    '\u{AAB8}',
    '\u{AABE}',
    '\u{AABF}',
    '\u{AAC1}',
    '\u{FE20}',
    '\u{FE21}',
    '\u{FE22}',
    '\u{FE23}',
    '\u{FE24}',
    '\u{FE25}',
    '\u{FE26}',
    '\u{10A0F}',
    '\u{10A38}',
    '\u{1D185}',
    '\u{1D186}',
    '\u{1D187}',
    '\u{1D188}',
    '\u{1D189}',
    '\u{1D1AA}',
    '\u{1D1AB}',
    '\u{1D1AC}',
    '\u{1D1AD}',
    '\u{1D242}',
    '\u{1D243}',
    '\u{1D244}',
];

/// The largest row or column index placeholders can number, in cells.
#[expect(clippy::cast_possible_truncation, reason = "the protocol numbers 297")]
pub const MAX_CELLS: u16 = DIACRITICS.len() as u16;

/// The text of the cell at `(row, col)` of an image shown through
/// placeholders, or `None` past the last numbered cell.
pub fn placeholder(row: u16, col: u16) -> Option<String> {
    let r = DIACRITICS.get(usize::from(row))?;
    let c = DIACRITICS.get(usize::from(col))?;
    Some([PLACEHOLDER, *r, *c].into_iter().collect())
}

/// The foreground colour that names image `id` in its placeholder cells:
/// its low 24 bits as red, green and blue.
pub fn image_color(id: u32) -> Color {
    let [_, r, g, b] = id.to_be_bytes();
    Color::Rgb(r, g, b)
}

/// Fills a single row `area` (height 1) with placeholder cells for row `row`
/// of image `id` over background `bg`. Cells beyond [`MAX_CELLS`] in either
/// axis are left blank with `bg`.
pub fn paint_placeholder_row(buf: &mut Buffer, area: Rect, id: u32, row: u16, bg: Color) {
    let style = Style::new().bg(bg).fg(image_color(id));
    let blank = Style::new().bg(bg);
    for (col, x) in (0u16..).zip(area.left()..area.right()) {
        let cell = &mut buf[(x, area.y)];
        cell.reset();
        if let Some(symbol) = placeholder(row, col) {
            cell.set_symbol(&symbol);
            cell.set_style(style);
        } else {
            cell.set_symbol(" ");
            cell.set_style(blank);
        }
    }
}

/// Fills `area` with placeholder cells for image `id` over background `bg`.
/// Cells beyond [`MAX_CELLS`] in either axis are left blank with `bg`.
pub fn paint_placeholders(buf: &mut Buffer, area: Rect, id: u32, bg: Color) {
    for (row, y) in (0u16..).zip(area.top()..area.bottom()) {
        paint_placeholder_row(buf, Rect::new(area.x, y, area.width, 1), id, row, bg);
    }
}

/// Raw bytes of images kept transmitted by default; the least recently shown
/// beyond these are deleted from the terminal. Rex keeps 10 MB of images per
/// pane and silently drops the oldest beyond that.
pub const DEFAULT_KEEP_BYTES: usize = 8 << 20;

#[derive(Debug, Clone, Copy)]
struct Entry {
    id: u32,
    bytes: usize,
    shown: u64,
}

/// Cache of Kitty virtual-placement images transmitted to the terminal,
/// keyed by content spec `K`.
#[derive(Debug)]
pub struct ImageCache<K> {
    by_spec: HashMap<K, Entry>,
    bytes: usize,
    keep_bytes: usize,
    next_id: u32,
    frame: u64,
}

impl<K: Eq + Hash + Clone> Default for ImageCache<K> {
    fn default() -> Self {
        Self::new(DEFAULT_KEEP_BYTES)
    }
}

impl<K: Eq + Hash + Clone> ImageCache<K> {
    pub fn new(keep_bytes: usize) -> Self {
        Self {
            by_spec: HashMap::new(),
            bytes: 0,
            keep_bytes,
            next_id: 1,
            frame: 0,
        }
    }

    /// Starts a frame; images touched during it are not evicted at its end.
    pub fn begin(&mut self) {
        self.frame += 1;
    }

    /// Number of images currently cached.
    pub fn len(&self) -> usize {
        self.by_spec.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_spec.is_empty()
    }

    /// Raw RGBA bytes of all currently cached images.
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// The id of the image showing `spec` (`cols × rows` cells), drawn with
    /// `draw` and transmitted into `out` the first time.
    pub fn get(
        &mut self,
        spec: &K,
        cols: u16,
        rows: u16,
        out: &mut String,
        draw: impl FnOnce(&K) -> Pixmap,
    ) -> u32 {
        if let Some(entry) = self.by_spec.get_mut(spec) {
            entry.shown = self.frame;
            return entry.id;
        }
        let id = self.next_id;
        // Ids fit the 24 bits a foreground colour carries, and never 0.
        self.next_id = self.next_id % 0x00FF_FFFF + 1;
        let pixmap = draw(spec);
        transmit(out, &pixmap, id, cols, rows);
        let entry = Entry {
            id,
            bytes: pixmap.data().len(),
            shown: self.frame,
        };
        self.bytes += entry.bytes;
        self.by_spec.insert(spec.clone(), entry);
        id
    }

    /// Deletes the least recently shown images until those kept fit the
    /// budget, never deleting one the current frame shows.
    pub fn evict(&mut self, out: &mut String) {
        if self.bytes <= self.keep_bytes {
            return;
        }
        let mut by_age: Vec<Entry> = self
            .by_spec
            .values()
            .filter(|entry| entry.shown != self.frame)
            .copied()
            .collect();
        by_age.sort_unstable_by_key(|entry| entry.shown);
        let mut gone = Vec::new();
        for entry in by_age {
            if self.bytes <= self.keep_bytes {
                break;
            }
            delete(out, entry.id);
            self.bytes -= entry.bytes;
            gone.push(entry.id);
        }
        self.by_spec.retain(|_, entry| !gone.contains(&entry.id));
    }

    /// Deletes every cached image from the terminal.
    pub fn clear(&mut self, out: &mut String) {
        for entry in self.by_spec.values() {
            delete(out, entry.id);
        }
        self.by_spec.clear();
        self.bytes = 0;
    }
}

/// Transmits `pixmap` as image `id` (raw RGBA, zlib-compressed) with a
/// virtual placement `cols` cells wide and `rows` cells tall.
pub fn transmit(out: &mut String, pixmap: &Pixmap, id: u32, cols: u16, rows: u16) {
    use flate2::write::ZlibEncoder;
    use std::fmt::Write as _;
    let mut z = ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    let _ = z.write_all(pixmap.data());
    let compressed = z.finish().unwrap_or_default();
    let data = base64::engine::general_purpose::STANDARD.encode(compressed);
    let mut chunks = data.as_bytes().chunks(4096).peekable();
    let mut first = true;
    while let Some(chunk) = chunks.next() {
        let more = u8::from(chunks.peek().is_some());
        if first {
            let _ = write!(
                out,
                "\x1b_Ga=T,U=1,f=32,o=z,s={},v={},i={id},c={cols},r={rows},q=2,m={more};",
                pixmap.width(),
                pixmap.height()
            );
            first = false;
        } else {
            let _ = write!(out, "\x1b_Gm={more};");
        }
        // Base64 is ASCII.
        out.push_str(std::str::from_utf8(chunk).unwrap_or_default());
        out.push_str("\x1b\\");
    }
}

/// Deletes image `id` and its placements.
pub fn delete(out: &mut String, id: u32) {
    use std::fmt::Write as _;
    let _ = write!(out, "\x1b_Ga=d,d=I,i={id},q=2\x1b\\");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixmap(_: &&str) -> Pixmap {
        Pixmap::new(4, 2).expect("pixmap")
    }

    #[test]
    fn placeholders_number_row_and_column_with_diacritics() {
        assert_eq!(
            placeholder(0, 0).as_deref(),
            Some("\u{10EEEE}\u{305}\u{305}")
        );
        assert_eq!(
            placeholder(0, 2).as_deref(),
            Some("\u{10EEEE}\u{305}\u{30E}")
        );
        assert_eq!(
            placeholder(2, 0).as_deref(),
            Some("\u{10EEEE}\u{30E}\u{305}")
        );
        assert_eq!(
            placeholder(0, MAX_CELLS - 1).as_deref(),
            Some("\u{10EEEE}\u{305}\u{1D244}")
        );
        assert_eq!(placeholder(0, MAX_CELLS), None);
        assert_eq!(placeholder(MAX_CELLS, 0), None);
        assert_eq!(image_color(0x0001_0203), Color::Rgb(1, 2, 3));
        // One cell wide, so ratatui lays the row out as the terminal does.
        let cell = placeholder(1, 7).expect("placeholder");
        assert_eq!(unicode_width::UnicodeWidthStr::width(cell.as_str()), 1);
    }

    #[test]
    fn an_image_is_transmitted_once_with_a_virtual_placement() {
        let mut images = ImageCache::default();
        let mut out = String::new();
        let mut drawn = 0;
        images.begin();
        let a = images.get(&"a.rs", 40, 2, &mut out, |s| {
            drawn += 1;
            pixmap(s)
        });
        assert!(
            out.starts_with(&format!(
                "\x1b_Ga=T,U=1,f=32,o=z,s=4,v=2,i={a},c=40,r=2,q=2,m=0;"
            )),
            "{out:?}"
        );
        out.clear();
        images.begin();
        let again = images.get(&"a.rs", 40, 2, &mut out, |s| {
            drawn += 1;
            pixmap(s)
        });
        assert_eq!((again, drawn, out.as_str()), (a, 1, ""));
    }

    #[test]
    fn eviction_deletes_the_least_recently_shown_but_never_what_is_on_screen() {
        // Each image is a quarter of what is kept.
        let quarter = |_: &String| Pixmap::new(1024, 512).expect("pixmap");
        let mut images = ImageCache::default();
        let mut out = String::new();
        images.begin();
        let first = images.get(&"first".to_owned(), 40, 1, &mut out, quarter);
        for i in 0..3 {
            images.begin();
            images.get(&format!("{i}"), 40, 1, &mut out, quarter);
        }
        images.evict(&mut out);
        assert_eq!(images.len(), 4, "they fit");
        // The oldest is shown again in the frame that overflows the cache.
        images.begin();
        images.get(&"first".to_owned(), 40, 1, &mut out, quarter);
        images.get(&"new".to_owned(), 40, 1, &mut out, quarter);
        images.get(&"newer".to_owned(), 40, 1, &mut out, quarter);
        out.clear();
        images.evict(&mut out);
        assert_eq!(images.bytes(), DEFAULT_KEEP_BYTES);
        assert!(images.by_spec.values().any(|entry| entry.id == first));
        // The images of "0" and "1" were shown least recently.
        assert_eq!(
            out,
            "\x1b_Ga=d,d=I,i=2,q=2\x1b\\\x1b_Ga=d,d=I,i=3,q=2\x1b\\"
        );
    }

    #[test]
    fn large_images_go_in_chunks_that_carry_the_keys_once() {
        let mut out = String::new();
        let mut big = Pixmap::new(400, 200).expect("pixmap");
        // Noise, so compression leaves several chunks.
        for (i, b) in big.data_mut().iter_mut().enumerate() {
            *b = u8::try_from(i.wrapping_mul(2_654_435_761) >> 24 & 0xFF).unwrap_or(0);
        }
        transmit(&mut out, &big, 7, 40, 1);
        let chunks: Vec<&str> = out.split_terminator("\x1b\\").collect();
        assert!(chunks.len() > 2, "{}", chunks.len());
        assert!(chunks[0].starts_with("\x1b_Ga=T,U=1,") && chunks[0].contains(",m=1;"));
        assert!(
            chunks[1..chunks.len() - 1]
                .iter()
                .all(|c| c.starts_with("\x1b_Gm=1;"))
        );
        assert!(chunks[chunks.len() - 1].starts_with("\x1b_Gm=0;"));
    }
}
