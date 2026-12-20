use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};

pub const TBWB_MAGIC: [u8; 4] = [b'T', b'B', b'W', b'B'];
pub const TBWB_VERSION: u16 = 2;
pub const HEADER_SIZE: usize = 16;
pub const MAX_VECTOR_SIZE: usize = 64 * 1024 * 1024;
pub const MAX_ITEMS_PER_SECTION: usize = 250_000;
pub const MAX_CONTOURS_PER_DOC: usize = 250_000;
pub const NO_BLOB: u32 = u32::MAX;

pub const FLAG_VECTOR_DEFLATE: u16 = 0x0001;
pub const FLAG_IMAGE_STYLES: u16 = 0x0002;
pub const FLAG_PDF_DOCUMENT: u16 = 0x0004;
pub const FLAG_PDF_EXTRAS: u16 = 0x0008;
pub const FLAG_MARKDOWN_DOCUMENT: u16 = 0x0010;
pub const FLAG_Z_ORDER: u16 = 0x0020;
pub const FLAG_GROUP_IDS: u16 = 0x0040;

const KNOWN_FLAGS: u16 = FLAG_VECTOR_DEFLATE
    | FLAG_IMAGE_STYLES
    | FLAG_PDF_DOCUMENT
    | FLAG_PDF_EXTRAS
    | FLAG_MARKDOWN_DOCUMENT
    | FLAG_Z_ORDER
    | FLAG_GROUP_IDS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CodecError {
    InvalidMagic = 1,
    UnsupportedVersion = 2,
    TruncatedData = 3,
    InvalidUtf8 = 4,
    InvalidLength = 5,
    DecompressionFailed = 6,
    InvalidBlobIndex = 7,
    InvalidInput = 8,
}

impl CodecError {
    pub fn message(self) -> &'static str {
        match self {
            CodecError::InvalidMagic => "Invalid TBWB magic header",
            CodecError::UnsupportedVersion => "Unsupported TBWB format version",
            CodecError::TruncatedData => "Truncated TBWB binary data",
            CodecError::InvalidUtf8 => "Invalid UTF-8 string in TBWB payload",
            CodecError::InvalidLength => "Invalid or excessive length in TBWB payload",
            CodecError::DecompressionFailed => "Failed to deflate-decompress TBWB vector payload",
            CodecError::InvalidBlobIndex => "Invalid blob index referenced in TBWB payload",
            CodecError::InvalidInput => "Invalid input document for TBWB encoding",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbStroke {
    pub id: String,
    pub color: [f64; 4],
    pub line_width: f64,
    pub preset_index: i32,
    #[serde(default)]
    pub is_eraser: bool,
    #[serde(default)]
    pub is_catmull_rom: bool,
    #[serde(default)]
    pub is_sharpie: bool,
    #[serde(default)]
    pub is_highlighter: bool,
    pub points: Vec<[f64; 2]>,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbImage {
    pub id: String,
    pub position: [f64; 2],
    pub size: [f64; 2],
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub blob_index: Option<u32>,
    #[serde(default)]
    pub has_border: bool,
    #[serde(default)]
    pub blur_edges: bool,
    #[serde(default)]
    pub caption: String,
    #[serde(default)]
    pub z_order: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbFill {
    pub id: String,
    pub color: [f64; 4],
    pub opacity: f64,
    pub preset_index: i32,
    pub contours: Vec<Vec<[f64; 2]>>,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbScene {
    pub id: String,
    pub name: String,
    pub center: [f64; 2],
    pub scale: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WbShapeBinding {
    pub shape_id: String,
    pub anchor: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbShape {
    pub id: String,
    pub kind: u8,
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub color: [f64; 4],
    pub preset_index: i32,
    pub line_width: f64,
    #[serde(default)]
    pub is_filled: bool,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub start_binding: Option<WbShapeBinding>,
    #[serde(default)]
    pub end_binding: Option<WbShapeBinding>,
    #[serde(default)]
    pub connector_style: u8,
    #[serde(default)]
    pub start_arrow_head: u8,
    #[serde(default)]
    pub end_arrow_head: u8,
    #[serde(default)]
    pub dash_style: u8,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbTextLabel {
    pub id: String,
    pub text: String,
    pub position: [f64; 2],
    pub font_size: f64,
    pub color: [f64; 4],
    pub preset_index: i32,
    #[serde(default)]
    pub is_bold: bool,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub z_order: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbPdfDocument {
    #[serde(default)]
    pub pdf_blob_index: Option<u32>,
    pub page_gap: f64,
    pub scroll_mode: u8,
    pub appearance_mode: u8,
    pub page_sizes: Vec<[f64; 2]>,
    #[serde(default)]
    pub extras_json: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WbDocument {
    #[serde(default)]
    pub strokes: Vec<WbStroke>,
    #[serde(default)]
    pub images: Vec<WbImage>,
    #[serde(default)]
    pub fills: Vec<WbFill>,
    #[serde(default)]
    pub scenes: Vec<WbScene>,
    #[serde(default)]
    pub shapes: Vec<WbShape>,
    #[serde(default)]
    pub text_labels: Vec<WbTextLabel>,
    #[serde(default)]
    pub pdf_document: Option<WbPdfDocument>,
    #[serde(default)]
    pub markdown_json: Option<String>,
}

// MARK: - Split Discrete Metadata + Bit-Exact Float64 Buffer (for C-ABI / WASM FFI)

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbStrokeMeta {
    pub id: String,
    pub preset_index: i32,
    #[serde(default)]
    pub is_eraser: bool,
    #[serde(default)]
    pub is_catmull_rom: bool,
    #[serde(default)]
    pub is_sharpie: bool,
    #[serde(default)]
    pub is_highlighter: bool,
    pub point_count: usize,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbImageMeta {
    pub id: String,
    #[serde(default)]
    pub blob_index: Option<u32>,
    #[serde(default)]
    pub has_border: bool,
    #[serde(default)]
    pub blur_edges: bool,
    #[serde(default)]
    pub caption: String,
    #[serde(default)]
    pub z_order: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbFillMeta {
    pub id: String,
    pub preset_index: i32,
    pub contour_point_counts: Vec<usize>,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbSceneMeta {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbShapeMeta {
    pub id: String,
    pub kind: u8,
    pub preset_index: i32,
    #[serde(default)]
    pub is_filled: bool,
    #[serde(default)]
    pub start_binding: Option<WbShapeBinding>,
    #[serde(default)]
    pub end_binding: Option<WbShapeBinding>,
    #[serde(default)]
    pub connector_style: u8,
    #[serde(default)]
    pub start_arrow_head: u8,
    #[serde(default)]
    pub end_arrow_head: u8,
    #[serde(default)]
    pub dash_style: u8,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub z_order: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbTextLabelMeta {
    pub id: String,
    pub text: String,
    pub preset_index: i32,
    #[serde(default)]
    pub is_bold: bool,
    #[serde(default)]
    pub z_order: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbPdfMeta {
    #[serde(default)]
    pub pdf_blob_index: Option<u32>,
    pub scroll_mode: u8,
    pub appearance_mode: u8,
    pub page_count: usize,
    #[serde(default)]
    pub extras_json: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WbMetaDoc {
    #[serde(default)]
    pub strokes: Vec<WbStrokeMeta>,
    #[serde(default)]
    pub images: Vec<WbImageMeta>,
    #[serde(default)]
    pub fills: Vec<WbFillMeta>,
    #[serde(default)]
    pub scenes: Vec<WbSceneMeta>,
    #[serde(default)]
    pub shapes: Vec<WbShapeMeta>,
    #[serde(default)]
    pub text_labels: Vec<WbTextLabelMeta>,
    #[serde(default)]
    pub pdf_document: Option<WbPdfMeta>,
    #[serde(default)]
    pub markdown_json: Option<String>,
}

#[inline]
fn normalize_group_id(group_id: Option<String>) -> Option<String> {
    group_id.filter(|s| !s.is_empty())
}

impl WbDocument {
    pub fn into_meta_and_floats(self) -> (WbMetaDoc, Vec<f64>) {
        let mut floats = Vec::with_capacity(
            self.strokes.len() * 8
                + self.images.len() * 5
                + self.fills.len() * 8
                + self.scenes.len() * 3
                + self.shapes.len() * 10
                + self.text_labels.len() * 8
                + 16,
        );

        let strokes = self
            .strokes
            .into_iter()
            .map(|s| {
                floats.extend_from_slice(&s.color);
                floats.push(s.line_width);
                let point_count = s.points.len();
                for pt in s.points {
                    floats.push(pt[0]);
                    floats.push(pt[1]);
                }
                WbStrokeMeta {
                    id: s.id,
                    preset_index: s.preset_index,
                    is_eraser: s.is_eraser,
                    is_catmull_rom: s.is_catmull_rom,
                    is_sharpie: s.is_sharpie,
                    is_highlighter: s.is_highlighter,
                    point_count,
                    z_order: s.z_order,
                    group_id: normalize_group_id(s.group_id),
                }
            })
            .collect();

        let images = self
            .images
            .into_iter()
            .map(|img| {
                floats.extend_from_slice(&img.position);
                floats.extend_from_slice(&img.size);
                floats.push(img.rotation);
                WbImageMeta {
                    id: img.id,
                    blob_index: img.blob_index,
                    has_border: img.has_border,
                    blur_edges: img.blur_edges,
                    caption: img.caption,
                    z_order: img.z_order,
                }
            })
            .collect();

        let fills = self
            .fills
            .into_iter()
            .map(|f| {
                floats.extend_from_slice(&f.color);
                floats.push(f.opacity);
                let mut counts = Vec::with_capacity(f.contours.len());
                for loop_pts in f.contours {
                    counts.push(loop_pts.len());
                    for pt in loop_pts {
                        floats.push(pt[0]);
                        floats.push(pt[1]);
                    }
                }
                WbFillMeta {
                    id: f.id,
                    preset_index: f.preset_index,
                    contour_point_counts: counts,
                    z_order: f.z_order,
                    group_id: normalize_group_id(f.group_id),
                }
            })
            .collect();

        let scenes = self
            .scenes
            .into_iter()
            .map(|sc| {
                floats.extend_from_slice(&sc.center);
                floats.push(sc.scale);
                WbSceneMeta {
                    id: sc.id,
                    name: sc.name,
                }
            })
            .collect();

        let shapes = self
            .shapes
            .into_iter()
            .map(|sh| {
                floats.extend_from_slice(&sh.start);
                floats.extend_from_slice(&sh.end);
                floats.extend_from_slice(&sh.color);
                floats.push(sh.line_width);
                floats.push(sh.rotation);
                WbShapeMeta {
                    id: sh.id,
                    kind: sh.kind,
                    preset_index: sh.preset_index,
                    is_filled: sh.is_filled,
                    start_binding: sh.start_binding,
                    end_binding: sh.end_binding,
                    connector_style: sh.connector_style,
                    start_arrow_head: sh.start_arrow_head,
                    end_arrow_head: sh.end_arrow_head,
                    dash_style: sh.dash_style,
                    label: sh.label,
                    z_order: sh.z_order,
                    group_id: normalize_group_id(sh.group_id),
                }
            })
            .collect();

        let text_labels = self
            .text_labels
            .into_iter()
            .map(|lbl| {
                floats.extend_from_slice(&lbl.position);
                floats.push(lbl.font_size);
                floats.extend_from_slice(&lbl.color);
                floats.push(lbl.rotation);
                WbTextLabelMeta {
                    id: lbl.id,
                    text: lbl.text,
                    preset_index: lbl.preset_index,
                    is_bold: lbl.is_bold,
                    z_order: lbl.z_order,
                }
            })
            .collect();

        let pdf_document = self.pdf_document.map(|pdf| {
            floats.push(pdf.page_gap);
            let page_count = pdf.page_sizes.len();
            for sz in pdf.page_sizes {
                floats.push(sz[0]);
                floats.push(sz[1]);
            }
            WbPdfMeta {
                pdf_blob_index: pdf.pdf_blob_index,
                scroll_mode: pdf.scroll_mode,
                appearance_mode: pdf.appearance_mode,
                page_count,
                extras_json: pdf.extras_json,
            }
        });

        (
            WbMetaDoc {
                strokes,
                images,
                fills,
                scenes,
                shapes,
                text_labels,
                pdf_document,
                markdown_json: self.markdown_json,
            },
            floats,
        )
    }

    pub fn from_meta_and_floats(meta: WbMetaDoc, floats: &[f64]) -> Result<Self, CodecError> {
        let mut cursor = 0usize;
        let next_f64 = |c: &mut usize| -> Result<f64, CodecError> {
            let v = floats.get(*c).copied().ok_or(CodecError::InvalidInput)?;
            if !v.is_finite() {
                return Err(CodecError::InvalidInput);
            }
            *c += 1;
            Ok(v)
        };
        let next_pt = |c: &mut usize| -> Result<[f64; 2], CodecError> {
            Ok([next_f64(c)?, next_f64(c)?])
        };
        let next_color = |c: &mut usize| -> Result<[f64; 4], CodecError> {
            Ok([next_f64(c)?, next_f64(c)?, next_f64(c)?, next_f64(c)?])
        };

        if floats.len().saturating_sub(cursor) / 5 < meta.strokes.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut strokes = Vec::with_capacity(meta.strokes.len());
        for s in meta.strokes {
            let color = next_color(&mut cursor)?;
            let line_width = next_f64(&mut cursor)?;
            if floats.len().saturating_sub(cursor) / 2 < s.point_count {
                return Err(CodecError::InvalidInput);
            }
            let mut points = Vec::with_capacity(s.point_count);
            for _ in 0..s.point_count {
                points.push(next_pt(&mut cursor)?);
            }
            strokes.push(WbStroke {
                id: s.id,
                color,
                line_width,
                preset_index: s.preset_index,
                is_eraser: s.is_eraser,
                is_catmull_rom: s.is_catmull_rom,
                is_sharpie: s.is_sharpie,
                is_highlighter: s.is_highlighter,
                points,
                z_order: s.z_order,
                group_id: normalize_group_id(s.group_id),
            });
        }

        if floats.len().saturating_sub(cursor) / 5 < meta.images.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut images = Vec::with_capacity(meta.images.len());
        for img in meta.images {
            let position = next_pt(&mut cursor)?;
            let size = next_pt(&mut cursor)?;
            let rotation = next_f64(&mut cursor)?;
            images.push(WbImage {
                id: img.id,
                position,
                size,
                rotation,
                blob_index: img.blob_index,
                has_border: img.has_border,
                blur_edges: img.blur_edges,
                caption: img.caption,
                z_order: img.z_order,
            });
        }

        if floats.len().saturating_sub(cursor) / 5 < meta.fills.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut fills = Vec::with_capacity(meta.fills.len());
        for f in meta.fills {
            let color = next_color(&mut cursor)?;
            let opacity = next_f64(&mut cursor)?;
            let mut contours = Vec::with_capacity(f.contour_point_counts.len());
            for count in f.contour_point_counts {
                if floats.len().saturating_sub(cursor) / 2 < count {
                    return Err(CodecError::InvalidInput);
                }
                let mut loop_pts = Vec::with_capacity(count);
                for _ in 0..count {
                    loop_pts.push(next_pt(&mut cursor)?);
                }
                contours.push(loop_pts);
            }
            fills.push(WbFill {
                id: f.id,
                color,
                opacity,
                preset_index: f.preset_index,
                contours,
                z_order: f.z_order,
                group_id: normalize_group_id(f.group_id),
            });
        }

        if floats.len().saturating_sub(cursor) / 3 < meta.scenes.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut scenes = Vec::with_capacity(meta.scenes.len());
        for sc in meta.scenes {
            let center = next_pt(&mut cursor)?;
            let scale = next_f64(&mut cursor)?;
            scenes.push(WbScene {
                id: sc.id,
                name: sc.name,
                center,
                scale,
            });
        }

        if floats.len().saturating_sub(cursor) / 10 < meta.shapes.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut shapes = Vec::with_capacity(meta.shapes.len());
        for sh in meta.shapes {
            let start = next_pt(&mut cursor)?;
            let end = next_pt(&mut cursor)?;
            let color = next_color(&mut cursor)?;
            let line_width = next_f64(&mut cursor)?;
            let rotation = next_f64(&mut cursor)?;
            shapes.push(WbShape {
                id: sh.id,
                kind: sh.kind,
                start,
                end,
                color,
                preset_index: sh.preset_index,
                line_width,
                is_filled: sh.is_filled,
                rotation,
                start_binding: sh.start_binding,
                end_binding: sh.end_binding,
                connector_style: sh.connector_style,
                start_arrow_head: sh.start_arrow_head,
                end_arrow_head: sh.end_arrow_head,
                dash_style: sh.dash_style,
                label: sh.label,
                z_order: sh.z_order,
                group_id: normalize_group_id(sh.group_id),
            });
        }

        if floats.len().saturating_sub(cursor) / 8 < meta.text_labels.len() {
            return Err(CodecError::InvalidInput);
        }
        let mut text_labels = Vec::with_capacity(meta.text_labels.len());
        for lbl in meta.text_labels {
            let position = next_pt(&mut cursor)?;
            let font_size = next_f64(&mut cursor)?;
            let color = next_color(&mut cursor)?;
            let rotation = next_f64(&mut cursor)?;
            text_labels.push(WbTextLabel {
                id: lbl.id,
                text: lbl.text,
                position,
                font_size,
                color,
                preset_index: lbl.preset_index,
                is_bold: lbl.is_bold,
                rotation,
                z_order: lbl.z_order,
            });
        }

        let pdf_document = if let Some(pdf) = meta.pdf_document {
            let page_gap = next_f64(&mut cursor)?;
            if floats.len().saturating_sub(cursor) / 2 < pdf.page_count {
                return Err(CodecError::InvalidInput);
            }
            let mut page_sizes = Vec::with_capacity(pdf.page_count);
            for _ in 0..pdf.page_count {
                page_sizes.push(next_pt(&mut cursor)?);
            }
            Some(WbPdfDocument {
                pdf_blob_index: pdf.pdf_blob_index,
                page_gap,
                scroll_mode: pdf.scroll_mode,
                appearance_mode: pdf.appearance_mode,
                page_sizes,
                extras_json: pdf.extras_json,
            })
        } else {
            None
        };

        if cursor != floats.len() {
            return Err(CodecError::InvalidInput);
        }

        Ok(WbDocument {
            strokes,
            images,
            fills,
            scenes,
            shapes,
            text_labels,
            pdf_document,
            markdown_json: meta.markdown_json,
        })
    }
}

pub struct DecodedWb<'a> {
    pub document: WbDocument,
    pub blobs: Vec<&'a [u8]>,
}

pub fn is_binary_wb(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[0..4] == TBWB_MAGIC
}

/// Deduplicates non-empty blobs using length buckets + lazy SHA-256 hashing.
struct BlobDeduplicator<'a> {
    input_blobs: &'a [&'a [u8]],
    unique_blobs: Vec<&'a [u8]>,
    buckets_by_len: HashMap<usize, Vec<usize>>,
    cached_hashes: Vec<Option<[u8; 32]>>,
}

impl<'a> BlobDeduplicator<'a> {
    fn new(input_blobs: &'a [&'a [u8]]) -> Self {
        Self {
            input_blobs,
            unique_blobs: Vec::new(),
            buckets_by_len: HashMap::new(),
            cached_hashes: Vec::new(),
        }
    }

    fn resolve(&mut self, blob_index: Option<u32>) -> Result<u32, CodecError> {
        let Some(idx) = blob_index else {
            return Ok(NO_BLOB);
        };
        let Some(&blob) = self.input_blobs.get(idx as usize) else {
            return Err(CodecError::InvalidBlobIndex);
        };
        if blob.is_empty() {
            return Ok(NO_BLOB);
        }

        let len = blob.len();
        if let Some(candidates) = self.buckets_by_len.get_mut(&len) {
            let incoming_hash = Sha256::digest(blob);
            for &existing_idx in candidates.iter() {
                if self.cached_hashes[existing_idx].is_none() {
                    let h: [u8; 32] = Sha256::digest(self.unique_blobs[existing_idx]).into();
                    self.cached_hashes[existing_idx] = Some(h);
                }
                if self.cached_hashes[existing_idx].as_ref() == Some(incoming_hash.as_slice().try_into().unwrap())
                    && self.unique_blobs[existing_idx] == blob
                {
                    return Ok(existing_idx as u32);
                }
            }
            let new_idx = self.unique_blobs.len();
            self.unique_blobs.push(blob);
            self.cached_hashes.push(Some(incoming_hash.into()));
            candidates.push(new_idx);
            return Ok(new_idx as u32);
        }

        let new_idx = self.unique_blobs.len();
        self.unique_blobs.push(blob);
        self.cached_hashes.push(None);
        self.buckets_by_len.insert(len, vec![new_idx]);
        Ok(new_idx as u32)
    }
}

#[inline]
fn write_u8(buf: &mut Vec<u8>, v: u8) {
    buf.push(v);
}

#[inline]
fn write_u16_le(buf: &mut Vec<u8>, v: u16) {
    buf.extend_from_slice(&v.to_le_bytes());
}

#[inline]
fn write_u32_le(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}

#[inline]
fn write_i32_le(buf: &mut Vec<u8>, v: i32) {
    buf.extend_from_slice(&v.to_le_bytes());
}

#[inline]
fn write_f64_le(buf: &mut Vec<u8>, v: f64) -> Result<(), CodecError> {
    if !v.is_finite() {
        return Err(CodecError::InvalidInput);
    }
    buf.extend_from_slice(&v.to_le_bytes());
    Ok(())
}

#[inline]
fn write_point_le(buf: &mut Vec<u8>, p: [f64; 2]) -> Result<(), CodecError> {
    write_f64_le(buf, p[0])?;
    write_f64_le(buf, p[1])
}

#[inline]
fn write_color_le(buf: &mut Vec<u8>, c: [f64; 4]) -> Result<(), CodecError> {
    write_f64_le(buf, c[0])?;
    write_f64_le(buf, c[1])?;
    write_f64_le(buf, c[2])?;
    write_f64_le(buf, c[3])
}

fn write_str(buf: &mut Vec<u8>, s: &str) -> Result<(), CodecError> {
    let bytes = s.as_bytes();
    let len = u32::try_from(bytes.len()).map_err(|_| CodecError::InvalidLength)?;
    write_u32_le(buf, len);
    buf.extend_from_slice(bytes);
    Ok(())
}

fn write_sparse_group_ids<'a, I>(buf: &mut Vec<u8>, iter: I) -> Result<(), CodecError>
where
    I: Iterator<Item = (usize, Option<&'a str>)>,
{
    let mut entries: Vec<(u32, &'a str)> = Vec::new();
    for (idx, g) in iter {
        if let Some(s) = g.filter(|s| !s.is_empty()) {
            let idx_u32 = u32::try_from(idx).map_err(|_| CodecError::InvalidLength)?;
            entries.push((idx_u32, s));
        }
    }
    let count = u32::try_from(entries.len()).map_err(|_| CodecError::InvalidLength)?;
    write_u32_le(buf, count);
    for (idx, gid) in entries {
        write_u32_le(buf, idx);
        write_str(buf, gid)?;
    }
    Ok(())
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    #[inline]
    fn ensure(&self, count: usize) -> Result<(), CodecError> {
        if self.pos.checked_add(count).map_or(true, |end| end > self.data.len()) {
            return Err(CodecError::TruncatedData);
        }
        Ok(())
    }

    #[inline]
    fn read_u8(&mut self) -> Result<u8, CodecError> {
        self.ensure(1)?;
        let v = self.data[self.pos];
        self.pos += 1;
        Ok(v)
    }

    #[inline]
    fn read_u16_le(&mut self) -> Result<u16, CodecError> {
        self.ensure(2)?;
        let v = u16::from_le_bytes(self.data[self.pos..self.pos + 2].try_into().unwrap());
        self.pos += 2;
        Ok(v)
    }

    #[inline]
    fn read_u32_le(&mut self) -> Result<u32, CodecError> {
        self.ensure(4)?;
        let v = u32::from_le_bytes(self.data[self.pos..self.pos + 4].try_into().unwrap());
        self.pos += 4;
        Ok(v)
    }

    #[inline]
    fn read_i32_le(&mut self) -> Result<i32, CodecError> {
        self.ensure(4)?;
        let v = i32::from_le_bytes(self.data[self.pos..self.pos + 4].try_into().unwrap());
        self.pos += 4;
        Ok(v)
    }

    #[inline]
    fn read_f64_le(&mut self) -> Result<f64, CodecError> {
        self.ensure(8)?;
        let v = f64::from_le_bytes(self.data[self.pos..self.pos + 8].try_into().unwrap());
        if !v.is_finite() {
            return Err(CodecError::InvalidInput);
        }
        self.pos += 8;
        Ok(v)
    }

    #[inline]
    fn read_point_le(&mut self) -> Result<[f64; 2], CodecError> {
        let x = self.read_f64_le()?;
        let y = self.read_f64_le()?;
        Ok([x, y])
    }

    #[inline]
    fn read_color_le(&mut self) -> Result<[f64; 4], CodecError> {
        let r = self.read_f64_le()?;
        let g = self.read_f64_le()?;
        let b = self.read_f64_le()?;
        let a = self.read_f64_le()?;
        Ok([r, g, b, a])
    }

    fn read_slice(&mut self, len: usize) -> Result<&'a [u8], CodecError> {
        self.ensure(len)?;
        let slice = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Ok(slice)
    }

    fn read_str(&mut self) -> Result<String, CodecError> {
        let len = self.read_u32_le()? as usize;
        if len > MAX_VECTOR_SIZE {
            return Err(CodecError::InvalidLength);
        }
        let bytes = self.read_slice(len)?;
        std::str::from_utf8(bytes)
            .map(|s| s.to_owned())
            .map_err(|_| CodecError::InvalidUtf8)
    }

    fn read_count(&mut self, item_min_bytes: usize) -> Result<usize, CodecError> {
        let count = self.read_u32_le()? as usize;
        let remaining = self.data.len().saturating_sub(self.pos);
        if count.saturating_mul(item_min_bytes) > remaining {
            return Err(CodecError::TruncatedData);
        }
        Ok(count)
    }

    fn read_capped_count(
        &mut self,
        item_min_bytes: usize,
        max_count: usize,
    ) -> Result<usize, CodecError> {
        let count = self.read_count(item_min_bytes)?;
        if count > max_count {
            return Err(CodecError::InvalidLength);
        }
        Ok(count)
    }
}

pub fn encode_wb(doc: &WbDocument, input_blobs: &[&[u8]]) -> Result<Vec<u8>, CodecError> {
    let mut dedup = BlobDeduplicator::new(input_blobs);

    let mut image_blob_indices = Vec::with_capacity(doc.images.len());
    for img in &doc.images {
        image_blob_indices.push(dedup.resolve(img.blob_index)?);
    }

    let pdf_blob_idx = match &doc.pdf_document {
        Some(pdf) => dedup.resolve(pdf.pdf_blob_index)?,
        None => NO_BLOB,
    };

    let has_image_styles = doc
        .images
        .iter()
        .any(|img| img.has_border || img.blur_edges || !img.caption.is_empty());
    let has_pdf = doc.pdf_document.is_some();
    let has_pdf_extras = doc
        .pdf_document
        .as_ref()
        .and_then(|p| p.extras_json.as_ref())
        .is_some();
    let has_markdown = doc.markdown_json.is_some();
    let has_z_order = doc.strokes.iter().any(|s| s.z_order.is_some())
        || doc.images.iter().any(|i| i.z_order.is_some())
        || doc.fills.iter().any(|f| f.z_order.is_some())
        || doc.shapes.iter().any(|s| s.z_order.is_some())
        || doc.text_labels.iter().any(|t| t.z_order.is_some());
    let has_non_empty_group = |g: &Option<String>| g.as_deref().map_or(false, |s| !s.is_empty());
    let has_group_ids = doc.strokes.iter().any(|s| has_non_empty_group(&s.group_id))
        || doc.fills.iter().any(|f| has_non_empty_group(&f.group_id))
        || doc.shapes.iter().any(|s| has_non_empty_group(&s.group_id));

    let mut flags: u16 = 0;
    if has_image_styles {
        flags |= FLAG_IMAGE_STYLES;
    }
    if has_pdf {
        flags |= FLAG_PDF_DOCUMENT;
    }
    if has_pdf_extras {
        flags |= FLAG_PDF_EXTRAS;
    }
    if has_markdown {
        flags |= FLAG_MARKDOWN_DOCUMENT;
    }
    if has_z_order {
        flags |= FLAG_Z_ORDER;
    }
    if has_group_ids {
        flags |= FLAG_GROUP_IDS;
    }

    let mut vector_buf = Vec::with_capacity(4096);

    // 6 section counts
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.strokes.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.images.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.fills.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.scenes.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.shapes.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    write_u32_le(
        &mut vector_buf,
        u32::try_from(doc.text_labels.len()).map_err(|_| CodecError::InvalidLength)?,
    );

    // Strokes
    for s in &doc.strokes {
        write_str(&mut vector_buf, &s.id)?;
        write_color_le(&mut vector_buf, s.color)?;
        write_f64_le(&mut vector_buf, s.line_width)?;
        write_i32_le(&mut vector_buf, s.preset_index);
        let mut s_flags = 0u8;
        if s.is_eraser {
            s_flags |= 0x01;
        }
        if s.is_catmull_rom {
            s_flags |= 0x02;
        }
        if s.is_sharpie {
            s_flags |= 0x04;
        }
        if s.is_highlighter {
            s_flags |= 0x08;
        }
        write_u8(&mut vector_buf, s_flags);
        write_u32_le(
            &mut vector_buf,
            u32::try_from(s.points.len()).map_err(|_| CodecError::InvalidLength)?,
        );
        for &pt in &s.points {
            write_point_le(&mut vector_buf, pt)?;
        }
    }

    // PlacedImages
    for (img, &blob_idx) in doc.images.iter().zip(image_blob_indices.iter()) {
        write_str(&mut vector_buf, &img.id)?;
        write_point_le(&mut vector_buf, img.position)?;
        write_point_le(&mut vector_buf, img.size)?;
        write_f64_le(&mut vector_buf, img.rotation)?;
        write_u32_le(&mut vector_buf, blob_idx);
    }

    // Fills
    for fill in &doc.fills {
        write_str(&mut vector_buf, &fill.id)?;
        write_color_le(&mut vector_buf, fill.color)?;
        write_f64_le(&mut vector_buf, fill.opacity)?;
        write_i32_le(&mut vector_buf, fill.preset_index);
        write_u32_le(
            &mut vector_buf,
            u32::try_from(fill.contours.len()).map_err(|_| CodecError::InvalidLength)?,
        );
        for contour in &fill.contours {
            write_u32_le(
                &mut vector_buf,
                u32::try_from(contour.len()).map_err(|_| CodecError::InvalidLength)?,
            );
            for &pt in contour {
                write_point_le(&mut vector_buf, pt)?;
            }
        }
    }

    // Scenes
    for scene in &doc.scenes {
        write_str(&mut vector_buf, &scene.id)?;
        write_str(&mut vector_buf, &scene.name)?;
        write_point_le(&mut vector_buf, scene.center)?;
        write_f64_le(&mut vector_buf, scene.scale)?;
    }

    // Shapes
    for shape in &doc.shapes {
        write_str(&mut vector_buf, &shape.id)?;
        write_u8(&mut vector_buf, shape.kind);
        write_point_le(&mut vector_buf, shape.start)?;
        write_point_le(&mut vector_buf, shape.end)?;
        write_color_le(&mut vector_buf, shape.color)?;
        write_i32_le(&mut vector_buf, shape.preset_index);
        write_f64_le(&mut vector_buf, shape.line_width)?;

        let default_end: u8 = if shape.kind == 5 { 1 } else { 0 };
        let has_extras = shape.start_arrow_head != 0
            || shape.end_arrow_head != default_end
            || shape.dash_style != 0;
        let trimmed_label = shape.label.trim();
        let has_label = !trimmed_label.is_empty();

        let mut sh_flags = 0u8;
        if shape.is_filled {
            sh_flags |= 0x01;
        }
        if shape.start_binding.is_some() {
            sh_flags |= 0x02;
        }
        if shape.end_binding.is_some() {
            sh_flags |= 0x04;
        }
        sh_flags |= (shape.connector_style & 0x03) << 3;
        if has_extras {
            sh_flags |= 0x20;
        }
        if has_label {
            sh_flags |= 0x40;
        }
        write_u8(&mut vector_buf, sh_flags);
        write_f64_le(&mut vector_buf, shape.rotation)?;

        if let Some(ref b) = shape.start_binding {
            write_str(&mut vector_buf, &b.shape_id)?;
            write_u8(&mut vector_buf, b.anchor);
        }
        if let Some(ref b) = shape.end_binding {
            write_str(&mut vector_buf, &b.shape_id)?;
            write_u8(&mut vector_buf, b.anchor);
        }
        if has_extras {
            let arrow_byte = (shape.start_arrow_head & 0x0F) | ((shape.end_arrow_head & 0x0F) << 4);
            write_u8(&mut vector_buf, arrow_byte);
            write_u8(&mut vector_buf, shape.dash_style);
        }
        if has_label {
            write_str(&mut vector_buf, trimmed_label)?;
        }
    }

    // TextLabels
    for label in &doc.text_labels {
        write_str(&mut vector_buf, &label.id)?;
        write_str(&mut vector_buf, &label.text)?;
        write_point_le(&mut vector_buf, label.position)?;
        write_f64_le(&mut vector_buf, label.font_size)?;
        write_color_le(&mut vector_buf, label.color)?;
        write_i32_le(&mut vector_buf, label.preset_index);
        write_u8(&mut vector_buf, if label.is_bold { 0x01 } else { 0x00 });
        write_f64_le(&mut vector_buf, label.rotation)?;
    }

    // Optional section 1: FLAG_IMAGE_STYLES
    if has_image_styles {
        for img in &doc.images {
            let mut style_flags = 0u8;
            if img.has_border {
                style_flags |= 0x01;
            }
            if img.blur_edges {
                style_flags |= 0x02;
            }
            write_u8(&mut vector_buf, style_flags);
            write_str(&mut vector_buf, &img.caption)?;
        }
    }

    // Optional section 2: FLAG_PDF_DOCUMENT (+ FLAG_PDF_EXTRAS)
    if let Some(ref pdf) = doc.pdf_document {
        write_u32_le(&mut vector_buf, pdf_blob_idx);
        write_f64_le(&mut vector_buf, pdf.page_gap)?;
        write_u8(&mut vector_buf, pdf.scroll_mode);
        write_u8(&mut vector_buf, pdf.appearance_mode);
        write_u32_le(
            &mut vector_buf,
            u32::try_from(pdf.page_sizes.len()).map_err(|_| CodecError::InvalidLength)?,
        );
        for &sz in &pdf.page_sizes {
            write_point_le(&mut vector_buf, sz)?;
        }
        if let Some(ref extras_json) = pdf.extras_json {
            write_str(&mut vector_buf, extras_json)?;
        }
    }

    // Optional section 3: FLAG_MARKDOWN_DOCUMENT
    if let Some(ref md_json) = doc.markdown_json {
        write_str(&mut vector_buf, md_json)?;
    }

    // Optional section 4: FLAG_Z_ORDER
    if has_z_order {
        for s in &doc.strokes {
            write_i32_le(&mut vector_buf, s.z_order.unwrap_or(i32::MIN));
        }
        for i in &doc.images {
            write_i32_le(&mut vector_buf, i.z_order.unwrap_or(i32::MIN));
        }
        for f in &doc.fills {
            write_i32_le(&mut vector_buf, f.z_order.unwrap_or(i32::MIN));
        }
        for s in &doc.shapes {
            write_i32_le(&mut vector_buf, s.z_order.unwrap_or(i32::MIN));
        }
        for t in &doc.text_labels {
            write_i32_le(&mut vector_buf, t.z_order.unwrap_or(i32::MIN));
        }
    }

    // Optional section 5: FLAG_GROUP_IDS (sparse [u32 count, (u32 index, str group_id)...] per collection)
    if has_group_ids {
        write_sparse_group_ids(
            &mut vector_buf,
            doc.strokes
                .iter()
                .enumerate()
                .map(|(i, s)| (i, s.group_id.as_deref())),
        )?;
        write_sparse_group_ids(
            &mut vector_buf,
            doc.fills
                .iter()
                .enumerate()
                .map(|(i, f)| (i, f.group_id.as_deref())),
        )?;
        write_sparse_group_ids(
            &mut vector_buf,
            doc.shapes
                .iter()
                .enumerate()
                .map(|(i, s)| (i, s.group_id.as_deref())),
        )?;
    }

    let uncompressed_len =
        u32::try_from(vector_buf.len()).map_err(|_| CodecError::InvalidLength)?;
    if vector_buf.len() > MAX_VECTOR_SIZE {
        return Err(CodecError::InvalidLength);
    }

    // Compress vector section with raw RFC 1951 deflate if it shrinks output
    let mut compressed = Vec::new();
    let payload_slice: &[u8];
    if vector_buf.len() >= 64 {
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        if encoder.write_all(&vector_buf).is_ok() {
            if let Ok(done) = encoder.finish() {
                if done.len() < vector_buf.len() {
                    compressed = done;
                }
            }
        }
    }
    if !compressed.is_empty() {
        flags |= FLAG_VECTOR_DEFLATE;
        payload_slice = &compressed;
    } else {
        payload_slice = &vector_buf;
    }

    let payload_len = u32::try_from(payload_slice.len()).map_err(|_| CodecError::InvalidLength)?;

    let blobs_total_bytes: usize = 4 + dedup.unique_blobs.iter().map(|b| 4 + b.len()).sum::<usize>();
    let mut out = Vec::with_capacity(HEADER_SIZE + payload_slice.len() + blobs_total_bytes);

    out.extend_from_slice(&TBWB_MAGIC);
    write_u16_le(&mut out, TBWB_VERSION);
    write_u16_le(&mut out, flags);
    write_u32_le(&mut out, payload_len);
    write_u32_le(&mut out, uncompressed_len);
    out.extend_from_slice(payload_slice);

    write_u32_le(
        &mut out,
        u32::try_from(dedup.unique_blobs.len()).map_err(|_| CodecError::InvalidLength)?,
    );
    for blob in &dedup.unique_blobs {
        write_u32_le(
            &mut out,
            u32::try_from(blob.len()).map_err(|_| CodecError::InvalidLength)?,
        );
        out.extend_from_slice(blob);
    }

    Ok(out)
}

pub fn decode_wb<'a>(data: &'a [u8]) -> Result<DecodedWb<'a>, CodecError> {
    if data.len() < HEADER_SIZE {
        return Err(CodecError::TruncatedData);
    }
    let mut top = Reader::new(data);
    let magic = top.read_slice(4)?;
    if magic != TBWB_MAGIC {
        return Err(CodecError::InvalidMagic);
    }
    let version = top.read_u16_le()?;
    if version != TBWB_VERSION {
        return Err(CodecError::UnsupportedVersion);
    }
    let flags = top.read_u16_le()?;
    let vector_payload_len = top.read_u32_le()? as usize;
    let vector_uncompressed_len = top.read_u32_le()? as usize;
    if vector_uncompressed_len > MAX_VECTOR_SIZE {
        return Err(CodecError::InvalidLength);
    }

    let compressed_or_raw = top.read_slice(vector_payload_len)?;

    let owned_uncompressed: Vec<u8>;
    let vector_bytes: &[u8] = if (flags & FLAG_VECTOR_DEFLATE) != 0 {
        let mut decoder = DeflateDecoder::new(compressed_or_raw);
        let mut buf = Vec::with_capacity(vector_uncompressed_len.min(1024 * 1024));
        let mut limited = (&mut decoder).take((MAX_VECTOR_SIZE + 1) as u64);
        limited
            .read_to_end(&mut buf)
            .map_err(|_| CodecError::DecompressionFailed)?;
        if buf.len() > MAX_VECTOR_SIZE || buf.len() != vector_uncompressed_len {
            return Err(CodecError::DecompressionFailed);
        }
        owned_uncompressed = buf;
        &owned_uncompressed
    } else {
        if vector_payload_len != vector_uncompressed_len {
            return Err(CodecError::InvalidLength);
        }
        compressed_or_raw
    };

    // Parse trailing blob table first so we can validate blob indices while decoding
    let blob_count = top.read_capped_count(4, MAX_ITEMS_PER_SECTION)?;
    let mut blobs = Vec::with_capacity(blob_count);
    for _ in 0..blob_count {
        let len = top.read_u32_le()? as usize;
        let slice = top.read_slice(len)?;
        blobs.push(slice);
    }
    if top.pos != data.len() {
        return Err(CodecError::InvalidLength);
    }

    // Parse vector section
    let mut vr = Reader::new(vector_bytes);
    let stroke_count = vr.read_capped_count(44, MAX_ITEMS_PER_SECTION)?;
    let image_count = vr.read_capped_count(48, MAX_ITEMS_PER_SECTION)?;
    let fill_count = vr.read_capped_count(52, MAX_ITEMS_PER_SECTION)?;
    let scene_count = vr.read_capped_count(32, MAX_ITEMS_PER_SECTION)?;
    let shape_count = vr.read_capped_count(86, MAX_ITEMS_PER_SECTION)?;
    let text_label_count = vr.read_capped_count(65, MAX_ITEMS_PER_SECTION)?;

    let mut strokes = Vec::with_capacity(stroke_count);
    for _ in 0..stroke_count {
        let id = vr.read_str()?;
        let color = vr.read_color_le()?;
        let line_width = vr.read_f64_le()?;
        let preset_index = vr.read_i32_le()?;
        let s_flags = vr.read_u8()?;
        let pt_count = vr.read_count(16)?;
        let mut points = Vec::with_capacity(pt_count);
        for _ in 0..pt_count {
            points.push(vr.read_point_le()?);
        }
        strokes.push(WbStroke {
            id,
            color,
            line_width,
            preset_index,
            is_eraser: (s_flags & 0x01) != 0,
            is_catmull_rom: (s_flags & 0x02) != 0,
            is_sharpie: (s_flags & 0x04) != 0,
            is_highlighter: (s_flags & 0x08) != 0,
            points,
            z_order: None,
            group_id: None,
        });
    }

    let mut images = Vec::with_capacity(image_count);
    for _ in 0..image_count {
        let id = vr.read_str()?;
        let position = vr.read_point_le()?;
        let size = vr.read_point_le()?;
        let rotation = vr.read_f64_le()?;
        let raw_blob_idx = vr.read_u32_le()?;
        let blob_index = if raw_blob_idx == NO_BLOB {
            None
        } else if (raw_blob_idx as usize) < blobs.len() {
            Some(raw_blob_idx)
        } else {
            return Err(CodecError::InvalidBlobIndex);
        };
        images.push(WbImage {
            id,
            position,
            size,
            rotation,
            blob_index,
            has_border: false,
            blur_edges: false,
            caption: String::new(),
            z_order: None,
        });
    }

    let mut fills = Vec::with_capacity(fill_count);
    let mut total_contours = 0usize;
    for _ in 0..fill_count {
        let id = vr.read_str()?;
        let color = vr.read_color_le()?;
        let opacity = vr.read_f64_le()?;
        let preset_index = vr.read_i32_le()?;
        let contour_count = vr.read_capped_count(4, MAX_CONTOURS_PER_DOC)?;
        total_contours = total_contours
            .checked_add(contour_count)
            .ok_or(CodecError::InvalidLength)?;
        if total_contours > MAX_CONTOURS_PER_DOC {
            return Err(CodecError::InvalidLength);
        }
        let mut contours = Vec::with_capacity(contour_count);
        for _ in 0..contour_count {
            let pt_count = vr.read_count(16)?;
            let mut pts = Vec::with_capacity(pt_count);
            for _ in 0..pt_count {
                pts.push(vr.read_point_le()?);
            }
            contours.push(pts);
        }
        fills.push(WbFill {
            id,
            color,
            opacity,
            preset_index,
            contours,
            z_order: None,
            group_id: None,
        });
    }

    let mut scenes = Vec::with_capacity(scene_count);
    for _ in 0..scene_count {
        let id = vr.read_str()?;
        let name = vr.read_str()?;
        let center = vr.read_point_le()?;
        let scale = vr.read_f64_le()?;
        scenes.push(WbScene {
            id,
            name,
            center,
            scale,
        });
    }

    let mut shapes = Vec::with_capacity(shape_count);
    for _ in 0..shape_count {
        let id = vr.read_str()?;
        let kind = vr.read_u8()?;
        let start = vr.read_point_le()?;
        let end = vr.read_point_le()?;
        let color = vr.read_color_le()?;
        let preset_index = vr.read_i32_le()?;
        let line_width = vr.read_f64_le()?;
        let sh_flags = vr.read_u8()?;
        let rotation = vr.read_f64_le()?;

        let is_filled = (sh_flags & 0x01) != 0;
        let has_start_binding = (sh_flags & 0x02) != 0;
        let has_end_binding = (sh_flags & 0x04) != 0;
        let connector_style = (sh_flags >> 3) & 0x03;
        let has_extras = (sh_flags & 0x20) != 0;
        let has_label = (sh_flags & 0x40) != 0;

        let start_binding = if has_start_binding {
            let shape_id = vr.read_str()?;
            let anchor = vr.read_u8()?;
            Some(WbShapeBinding { shape_id, anchor })
        } else {
            None
        };

        let end_binding = if has_end_binding {
            let shape_id = vr.read_str()?;
            let anchor = vr.read_u8()?;
            Some(WbShapeBinding { shape_id, anchor })
        } else {
            None
        };

        let default_end: u8 = if kind == 5 { 1 } else { 0 };
        let (start_arrow_head, end_arrow_head, dash_style) = if has_extras {
            let arrow_byte = vr.read_u8()?;
            let dash = vr.read_u8()?;
            (arrow_byte & 0x0F, (arrow_byte >> 4) & 0x0F, dash)
        } else {
            (0, default_end, 0)
        };

        let label = if has_label {
            vr.read_str()?.trim().to_owned()
        } else {
            String::new()
        };

        shapes.push(WbShape {
            id,
            kind,
            start,
            end,
            color,
            preset_index,
            line_width,
            is_filled,
            rotation,
            start_binding,
            end_binding,
            connector_style,
            start_arrow_head,
            end_arrow_head,
            dash_style,
            label,
            z_order: None,
            group_id: None,
        });
    }

    let mut text_labels = Vec::with_capacity(text_label_count);
    for _ in 0..text_label_count {
        let id = vr.read_str()?;
        let text = vr.read_str()?;
        let position = vr.read_point_le()?;
        let font_size = vr.read_f64_le()?;
        let color = vr.read_color_le()?;
        let preset_index = vr.read_i32_le()?;
        let t_flags = vr.read_u8()?;
        let rotation = vr.read_f64_le()?;
        text_labels.push(WbTextLabel {
            id,
            text,
            position,
            font_size,
            color,
            preset_index,
            is_bold: (t_flags & 0x01) != 0,
            rotation,
            z_order: None,
        });
    }

    // Optional section 1: FLAG_IMAGE_STYLES
    if (flags & FLAG_IMAGE_STYLES) != 0 {
        for img in &mut images {
            let style_flags = vr.read_u8()?;
            let caption = vr.read_str()?;
            img.has_border = (style_flags & 0x01) != 0;
            img.blur_edges = (style_flags & 0x02) != 0;
            img.caption = caption;
        }
    }

    // Optional section 2: FLAG_PDF_DOCUMENT (+ FLAG_PDF_EXTRAS)
    let pdf_document = if (flags & FLAG_PDF_DOCUMENT) != 0 {
        let raw_pdf_blob = vr.read_u32_le()?;
        let pdf_blob_index = if raw_pdf_blob == NO_BLOB {
            None
        } else if (raw_pdf_blob as usize) < blobs.len() {
            Some(raw_pdf_blob)
        } else {
            return Err(CodecError::InvalidBlobIndex);
        };
        let page_gap = vr.read_f64_le()?;
        let scroll_mode = vr.read_u8()?;
        let appearance_mode = vr.read_u8()?;
        let page_count = vr.read_capped_count(16, MAX_ITEMS_PER_SECTION)?;
        let mut page_sizes = Vec::with_capacity(page_count);
        for _ in 0..page_count {
            page_sizes.push(vr.read_point_le()?);
        }
        let extras_json = if (flags & FLAG_PDF_EXTRAS) != 0 {
            Some(vr.read_str()?)
        } else {
            None
        };
        Some(WbPdfDocument {
            pdf_blob_index,
            page_gap,
            scroll_mode,
            appearance_mode,
            page_sizes,
            extras_json,
        })
    } else {
        None
    };

    // Optional section 3: FLAG_MARKDOWN_DOCUMENT
    let markdown_json = if (flags & FLAG_MARKDOWN_DOCUMENT) != 0 {
        Some(vr.read_str()?)
    } else {
        None
    };

    // Optional section 4: FLAG_Z_ORDER
    if (flags & FLAG_Z_ORDER) != 0 {
        let decode_z = |v: i32| if v == i32::MIN { None } else { Some(v) };
        for s in &mut strokes {
            s.z_order = decode_z(vr.read_i32_le()?);
        }
        for i in &mut images {
            i.z_order = decode_z(vr.read_i32_le()?);
        }
        for f in &mut fills {
            f.z_order = decode_z(vr.read_i32_le()?);
        }
        for s in &mut shapes {
            s.z_order = decode_z(vr.read_i32_le()?);
        }
        for t in &mut text_labels {
            t.z_order = decode_z(vr.read_i32_le()?);
        }
    }

    // Optional section 5: FLAG_GROUP_IDS
    if (flags & FLAG_GROUP_IDS) != 0 {
        let grouped_strokes = vr.read_capped_count(8, strokes.len())?;
        for _ in 0..grouped_strokes {
            let idx = vr.read_u32_le()? as usize;
            if idx >= strokes.len() {
                return Err(CodecError::InvalidLength);
            }
            let gid = vr.read_str()?;
            if !gid.is_empty() {
                strokes[idx].group_id = Some(gid);
            }
        }
        let grouped_fills = vr.read_capped_count(8, fills.len())?;
        for _ in 0..grouped_fills {
            let idx = vr.read_u32_le()? as usize;
            if idx >= fills.len() {
                return Err(CodecError::InvalidLength);
            }
            let gid = vr.read_str()?;
            if !gid.is_empty() {
                fills[idx].group_id = Some(gid);
            }
        }
        let grouped_shapes = vr.read_capped_count(8, shapes.len())?;
        for _ in 0..grouped_shapes {
            let idx = vr.read_u32_le()? as usize;
            if idx >= shapes.len() {
                return Err(CodecError::InvalidLength);
            }
            let gid = vr.read_str()?;
            if !gid.is_empty() {
                shapes[idx].group_id = Some(gid);
            }
        }
    }

    if (flags & !KNOWN_FLAGS) == 0 && vr.pos != vector_bytes.len() {
        return Err(CodecError::InvalidLength);
    }

    Ok(DecodedWb {
        document: WbDocument {
            strokes,
            images,
            fills,
            scenes,
            shapes,
            text_labels,
            pdf_document,
            markdown_json,
        },
        blobs,
    })
}
