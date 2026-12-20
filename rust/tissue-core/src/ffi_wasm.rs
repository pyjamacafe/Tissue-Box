use crate::flood_fill::{
    compute_fill_contours, subtract_fill_contours, BarrierCurveMode, BarrierEllipse,
    BarrierPolyline, SubtractFillResult,
};
use crate::geometry::{
    constrain_shape_end, erase_fills_kept_indices, erase_strokes_ops, normalize_angle,
    point_in_polygon, point_segment_distance_squared, recognize_shape, resized_free_rect,
    resized_rect, rotate_point, segment_segment_distance_squared, simplify_rdp, smooth_catmull_rom,
    smooth_stroke_points, snap_rotation_angle, stroke_bounds, EraseMode, EraseTarget, Point, Rect,
    SpatialHashGrid, StrokeDescriptor,
};
use crate::wb_codec::{decode_wb, encode_wb, is_binary_wb, WbDocument, WbMetaDoc};
use wasm_bindgen::prelude::*;

#[inline]
fn flat_to_points(flat: &[f64]) -> Vec<Point> {
    let n = flat.len() / 2;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        out.push(Point::new(flat[i * 2], flat[i * 2 + 1]));
    }
    out
}

#[inline]
fn points_to_flat(pts: &[Point]) -> Vec<f64> {
    let mut out = Vec::with_capacity(pts.len() * 2);
    for p in pts {
        out.push(p.x);
        out.push(p.y);
    }
    out
}

#[inline]
fn pack_contours_f64(contours: &[Vec<Point>]) -> Vec<f64> {
    let total: usize = 1 + contours.len() + contours.iter().map(|c| c.len() * 2).sum::<usize>();
    let mut out = Vec::with_capacity(total);
    out.push(contours.len() as f64);
    for c in contours {
        out.push(c.len() as f64);
        for p in c {
            out.push(p.x);
            out.push(p.y);
        }
    }
    out
}

#[wasm_bindgen]
pub fn wasm_simplify_rdp(flat_pts: &[f64], epsilon: f64) -> Vec<f64> {
    let pts = flat_to_points(flat_pts);
    points_to_flat(&simplify_rdp(&pts, epsilon))
}

#[wasm_bindgen]
pub fn wasm_smooth_catmull_rom(flat_pts: &[f64]) -> Vec<f64> {
    let pts = flat_to_points(flat_pts);
    points_to_flat(&smooth_catmull_rom(&pts))
}

#[wasm_bindgen]
pub fn wasm_smooth_stroke_points(flat_pts: &[f64], amount: f64) -> Vec<f64> {
    let pts = flat_to_points(flat_pts);
    points_to_flat(&smooth_stroke_points(&pts, amount))
}

/// Returns `[x, y, width, height]` or empty Vec if stroke has no points.
#[wasm_bindgen]
pub fn wasm_stroke_bounds(flat_pts: &[f64], line_width: f64, is_sharpie: bool) -> Vec<f64> {
    let pts = flat_to_points(flat_pts);
    match stroke_bounds(&pts, line_width, is_sharpie) {
        Some(r) => vec![r.x, r.y, r.width, r.height],
        None => Vec::new(),
    }
}

#[wasm_bindgen]
pub fn wasm_point_in_polygon(px: f64, py: f64, poly_flat: &[f64]) -> bool {
    let poly = flat_to_points(poly_flat);
    point_in_polygon(Point::new(px, py), &poly)
}

#[wasm_bindgen]
pub fn wasm_point_segment_distance_squared(
    px: f64,
    py: f64,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
) -> f64 {
    point_segment_distance_squared(Point::new(px, py), Point::new(ax, ay), Point::new(bx, by))
}

#[wasm_bindgen]
pub fn wasm_segment_segment_distance_squared(
    p1x: f64,
    p1y: f64,
    q1x: f64,
    q1y: f64,
    p2x: f64,
    p2y: f64,
    q2x: f64,
    q2y: f64,
) -> f64 {
    segment_segment_distance_squared(
        Point::new(p1x, p1y),
        Point::new(q1x, q1y),
        Point::new(p2x, p2y),
        Point::new(q2x, q2y),
    )
}

#[wasm_bindgen]
pub fn wasm_constrain_shape_end(
    start_x: f64,
    start_y: f64,
    end_x: f64,
    end_y: f64,
    is_line_like: bool,
) -> Vec<f64> {
    let p = constrain_shape_end(Point::new(start_x, start_y), Point::new(end_x, end_y), is_line_like);
    vec![p.x, p.y]
}

#[wasm_bindgen]
pub fn wasm_resized_rect(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    corner: i32,
    dx: f64,
    dy: f64,
    min_size: f64,
) -> Vec<f64> {
    match resized_rect(Rect::new(x, y, width, height), corner, dx, dy, min_size) {
        Some(r) => vec![r.x, r.y, r.width, r.height],
        None => Vec::new(),
    }
}

#[wasm_bindgen]
pub fn wasm_resized_free_rect(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    corner: i32,
    dx: f64,
    dy: f64,
    min_size: f64,
    lock_aspect: bool,
) -> Vec<f64> {
    match resized_free_rect(
        Rect::new(x, y, width, height),
        corner,
        dx,
        dy,
        min_size,
        lock_aspect,
    ) {
        Some(r) => vec![r.x, r.y, r.width, r.height],
        None => Vec::new(),
    }
}

#[wasm_bindgen]
pub fn wasm_normalize_angle(radians: f64) -> f64 {
    normalize_angle(radians)
}

#[wasm_bindgen]
pub fn wasm_rotate_point(px: f64, py: f64, pivot_x: f64, pivot_y: f64, radians: f64) -> Vec<f64> {
    let p = rotate_point(Point::new(px, py), Point::new(pivot_x, pivot_y), radians);
    vec![p.x, p.y]
}

/// Returns `[angle, snapped ? 1.0 : 0.0]`.
#[wasm_bindgen]
pub fn wasm_snap_rotation_angle(
    radians: f64,
    snap_to_step: bool,
    step_radians: f64,
    cardinal_threshold: f64,
) -> Vec<f64> {
    let (a, snapped) = snap_rotation_angle(radians, snap_to_step, step_radians, cardinal_threshold);
    vec![a, if snapped { 1.0 } else { 0.0 }]
}

#[wasm_bindgen]
pub fn wasm_recognize_shape(flat_pts: &[f64]) -> Vec<f64> {
    let pts = flat_to_points(flat_pts);
    match recognize_shape(&pts) {
        Some(out) => points_to_flat(&out),
        None => Vec::new(),
    }
}

fn wasm_erase_strokes_ops_inner(
    strokes_flat_pts: &[f64],
    stroke_pt_counts: &[u32],
    stroke_widths: &[f64],
    stroke_flags: &[u8],
    eraser_flat_pts: &[f64],
    eraser_line_width: f64,
    mode: u8,
    target: u8,
    grid: Option<&mut WasmSpatialHashGrid>,
) -> Vec<f64> {
    let all_pts = flat_to_points(strokes_flat_pts);
    let stroke_count = stroke_pt_counts.len();
    let mut descriptors = Vec::with_capacity(stroke_count);
    let mut offset = 0usize;
    for i in 0..stroke_count {
        let c = stroke_pt_counts[i] as usize;
        let end = (offset + c).min(all_pts.len());
        let f = stroke_flags.get(i).copied().unwrap_or(0);
        descriptors.push(StrokeDescriptor {
            points: &all_pts[offset..end],
            line_width: stroke_widths.get(i).copied().unwrap_or(2.0),
            is_eraser: (f & 0x01) != 0,
            is_sharpie: (f & 0x02) != 0,
            is_highlighter: (f & 0x04) != 0,
        });
        offset = end;
    }

    let eraser = flat_to_points(eraser_flat_pts);
    let erase_mode = if mode == 1 {
        EraseMode::Full
    } else {
        EraseMode::Partial
    };
    let erase_target = match target {
        1 => EraseTarget::Pen,
        2 => EraseTarget::Sharpie,
        3 => EraseTarget::Highlighter,
        4 => EraseTarget::Fill,
        _ => EraseTarget::All,
    };

    erase_strokes_ops(
        &descriptors,
        &eraser,
        eraser_line_width,
        erase_mode,
        erase_target,
        grid.map(|g| &mut g.inner),
    )
}

#[wasm_bindgen]
pub fn wasm_erase_strokes_ops(
    strokes_flat_pts: &[f64],
    stroke_pt_counts: &[u32],
    stroke_widths: &[f64],
    stroke_flags: &[u8],
    eraser_flat_pts: &[f64],
    eraser_line_width: f64,
    mode: u8,
    target: u8,
) -> Vec<f64> {
    wasm_erase_strokes_ops_inner(
        strokes_flat_pts,
        stroke_pt_counts,
        stroke_widths,
        stroke_flags,
        eraser_flat_pts,
        eraser_line_width,
        mode,
        target,
        None,
    )
}

#[wasm_bindgen]
pub fn wasm_erase_strokes_ops_with_grid(
    strokes_flat_pts: &[f64],
    stroke_pt_counts: &[u32],
    stroke_widths: &[f64],
    stroke_flags: &[u8],
    eraser_flat_pts: &[f64],
    eraser_line_width: f64,
    mode: u8,
    target: u8,
    grid: &mut WasmSpatialHashGrid,
) -> Vec<f64> {
    wasm_erase_strokes_ops_inner(
        strokes_flat_pts,
        stroke_pt_counts,
        stroke_widths,
        stroke_flags,
        eraser_flat_pts,
        eraser_line_width,
        mode,
        target,
        Some(grid),
    )
}

#[wasm_bindgen]
pub fn wasm_erase_fills_kept_indices(
    fills_flat_pts: &[f64],
    contour_pt_counts: &[u32],
    fill_contour_counts: &[u32],
    eraser_flat_pts: &[f64],
    eraser_line_width: f64,
    target: u8,
) -> Vec<u32> {
    let flat_pts = flat_to_points(fills_flat_pts);
    let mut fills: Vec<Vec<Vec<Point>>> = Vec::with_capacity(fill_contour_counts.len());
    let mut pt_off = 0usize;
    let mut c_off = 0usize;
    for &cc in fill_contour_counts {
        let cc_usize = cc as usize;
        let mut contours = Vec::with_capacity(cc_usize);
        for _ in 0..cc_usize {
            let pc = contour_pt_counts.get(c_off).copied().unwrap_or(0) as usize;
            c_off += 1;
            let end = (pt_off + pc).min(flat_pts.len());
            contours.push(flat_pts[pt_off..end].to_vec());
            pt_off = end;
        }
        fills.push(contours);
    }

    let eraser = flat_to_points(eraser_flat_pts);
    let erase_target = match target {
        1 => EraseTarget::Pen,
        2 => EraseTarget::Sharpie,
        3 => EraseTarget::Highlighter,
        4 => EraseTarget::Fill,
        _ => EraseTarget::All,
    };
    erase_fills_kept_indices(&fills, &eraser, eraser_line_width, erase_target)
        .into_iter()
        .map(|i| i as u32)
        .collect()
}

// MARK: - Spatial Hash Grid

#[wasm_bindgen]
pub struct WasmSpatialHashGrid {
    inner: SpatialHashGrid,
}

#[wasm_bindgen]
impl WasmSpatialHashGrid {
    #[wasm_bindgen(constructor)]
    pub fn new(cell_size: f64) -> Self {
        Self {
            inner: SpatialHashGrid::new(cell_size),
        }
    }

    pub fn invalidate(&mut self) {
        self.inner.invalidate();
    }

    pub fn rebuild_flat(&mut self, flat_xywh: &[f64]) {
        self.inner.invalidate();
        self.inner.append_from_flat(flat_xywh);
    }

    pub fn append_flat(&mut self, flat_xywh: &[f64]) {
        self.inner.append_from_flat(flat_xywh);
    }

    pub fn bounds_at(&self, index: usize) -> Vec<f64> {
        match self.inner.bounds_at(index) {
            Some(r) => vec![r.x, r.y, r.width, r.height],
            None => Vec::new(),
        }
    }

    pub fn count(&self) -> usize {
        self.inner.count()
    }

    pub fn query_indices(&mut self, x: f64, y: f64, width: f64, height: f64) -> Vec<u32> {
        self.inner
            .query_indices(Rect::new(x, y, width, height))
            .into_iter()
            .map(|i| i as u32)
            .collect()
    }
}

// MARK: - Flood Fill

/// Returns `[contourCount, ptCount0, x0, y0, ...]` or empty Vec if no closed region found.
#[wasm_bindgen]
pub fn wasm_compute_fill_contours(
    tap_x: f64,
    tap_y: f64,
    reg_x: f64,
    reg_y: f64,
    reg_w: f64,
    reg_h: f64,
    gap_tolerance: f64,
    clip_xywh: &[f64],
    poly_flat_pts: &[f64],
    poly_counts: &[u32],
    poly_widths: &[f64],
    poly_modes: &[u8],
    ellipses_flat: &[f64], // stride 6: [cx, cy, rx, ry, rotation, lineWidth]
) -> Vec<f64> {
    let flat_pts = flat_to_points(poly_flat_pts);
    let mut polylines = Vec::with_capacity(poly_counts.len());
    let mut off = 0usize;
    for (i, &c) in poly_counts.iter().enumerate() {
        let end = (off + c as usize).min(flat_pts.len());
        let mode = match poly_modes.get(i).copied().unwrap_or(0) {
            1 => BarrierCurveMode::ClosedPolygon,
            2 => BarrierCurveMode::CatmullRomStroke,
            3 => BarrierCurveMode::QuadSplineStroke,
            4 => BarrierCurveMode::CubicBezier,
            _ => BarrierCurveMode::Polyline,
        };
        polylines.push(BarrierPolyline {
            mode,
            line_width: poly_widths.get(i).copied().unwrap_or(1.5),
            points: &flat_pts[off..end],
        });
        off = end;
    }

    let ell_count = ellipses_flat.len() / 6;
    let mut ellipses = Vec::with_capacity(ell_count);
    for i in 0..ell_count {
        let base = i * 6;
        ellipses.push(BarrierEllipse {
            cx: ellipses_flat[base],
            cy: ellipses_flat[base + 1],
            rx: ellipses_flat[base + 2],
            ry: ellipses_flat[base + 3],
            rotation: ellipses_flat[base + 4],
            line_width: ellipses_flat[base + 5],
        });
    }

    let clip = if clip_xywh.len() >= 4 {
        Some(Rect::new(
            clip_xywh[0],
            clip_xywh[1],
            clip_xywh[2],
            clip_xywh[3],
        ))
    } else {
        None
    };

    match compute_fill_contours(
        Point::new(tap_x, tap_y),
        Rect::new(reg_x, reg_y, reg_w, reg_h),
        gap_tolerance,
        clip,
        &polylines,
        &ellipses,
    ) {
        Some(contours) => pack_contours_f64(&contours),
        None => Vec::new(),
    }
}

/// First element is status: `0.0 = unchanged`, `1.0 = empty`, `2.0 = replaced` followed by `[contourCount, ptCount0, x0, y0, ...]`.
#[wasm_bindgen]
pub fn wasm_subtract_fill_contours(
    existing_flat_pts: &[f64],
    existing_counts: &[u32],
    cut_flat_pts: &[f64],
    cut_counts: &[u32],
) -> Vec<f64> {
    let e_flat = flat_to_points(existing_flat_pts);
    let mut existing = Vec::with_capacity(existing_counts.len());
    let mut off = 0usize;
    for &c in existing_counts {
        let end = (off + c as usize).min(e_flat.len());
        existing.push(e_flat[off..end].to_vec());
        off = end;
    }

    let c_flat = flat_to_points(cut_flat_pts);
    let mut cut = Vec::with_capacity(cut_counts.len());
    let mut off = 0usize;
    for &c in cut_counts {
        let end = (off + c as usize).min(c_flat.len());
        cut.push(c_flat[off..end].to_vec());
        off = end;
    }

    match subtract_fill_contours(&existing, &cut) {
        SubtractFillResult::Unchanged => vec![0.0],
        SubtractFillResult::Empty => vec![1.0],
        SubtractFillResult::Contours(contours) => {
            let packed = pack_contours_f64(&contours);
            let mut out = Vec::with_capacity(1 + packed.len());
            out.push(2.0);
            out.extend_from_slice(&packed);
            out
        }
    }
}

// MARK: - TBWB Binary Codec

#[wasm_bindgen]
pub fn wasm_is_binary_wb(bytes: &[u8]) -> bool {
    is_binary_wb(bytes)
}

#[wasm_bindgen]
pub fn wasm_encode_wb(
    meta_json: &str,
    floats: &[f64],
    packed_blobs: &[u8],
    blob_lens: &[u32],
) -> Result<Vec<u8>, JsValue> {
    let meta: WbMetaDoc = serde_json::from_str(meta_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid WB metadata JSON: {e}")))?;
    let doc = WbDocument::from_meta_and_floats(meta, floats)
        .map_err(|err| JsValue::from_str(err.message()))?;

    let mut blobs: Vec<&[u8]> = Vec::with_capacity(blob_lens.len());
    let mut off = 0usize;
    for &len in blob_lens {
        let len_usize = len as usize;
        let end = off.checked_add(len_usize).ok_or_else(|| JsValue::from_str("Blob length overflow"))?;
        if end > packed_blobs.len() {
            return Err(JsValue::from_str("Packed blobs shorter than declared lengths"));
        }
        blobs.push(&packed_blobs[off..end]);
        off = end;
    }

    encode_wb(&doc, &blobs).map_err(|err| JsValue::from_str(err.message()))
}

#[wasm_bindgen]
pub struct WasmDecodedWb {
    meta_json: String,
    floats: Vec<f64>,
    blob_offsets: Vec<u32>,
    blob_lens: Vec<u32>,
}

#[wasm_bindgen]
impl WasmDecodedWb {
    #[wasm_bindgen(getter)]
    pub fn meta_json(&self) -> String {
        self.meta_json.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn floats(&self) -> Vec<f64> {
        self.floats.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn blob_offsets(&self) -> Vec<u32> {
        self.blob_offsets.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn blob_lens(&self) -> Vec<u32> {
        self.blob_lens.clone()
    }
}

#[wasm_bindgen]
pub fn wasm_decode_wb(data: &[u8]) -> Result<WasmDecodedWb, JsValue> {
    let base_addr = data.as_ptr() as usize;
    let crate::wb_codec::DecodedWb { document, blobs } =
        decode_wb(data).map_err(|err| JsValue::from_str(err.message()))?;
    let (meta, floats) = document.into_meta_and_floats();
    let meta_json = serde_json::to_string(&meta)
        .map_err(|e| JsValue::from_str(&format!("JSON serialize failed: {e}")))?;

    let mut blob_offsets = Vec::with_capacity(blobs.len());
    let mut blob_lens = Vec::with_capacity(blobs.len());
    for b in &blobs {
        let offset = (b.as_ptr() as usize) - base_addr;
        blob_offsets.push(offset as u32);
        blob_lens.push(b.len() as u32);
    }

    Ok(WasmDecodedWb {
        meta_json,
        floats,
        blob_offsets,
        blob_lens,
    })
}
