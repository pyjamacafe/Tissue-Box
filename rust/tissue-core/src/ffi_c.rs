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
use crate::wb_codec::{decode_wb, encode_wb, is_binary_wb, CodecError, WbDocument, WbMetaDoc};
use std::slice;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct TcPoint {
    pub x: f64,
    pub y: f64,
}

impl From<TcPoint> for Point {
    #[inline]
    fn from(p: TcPoint) -> Self {
        Point { x: p.x, y: p.y }
    }
}

impl From<Point> for TcPoint {
    #[inline]
    fn from(p: Point) -> Self {
        TcPoint { x: p.x, y: p.y }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct TcRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl From<TcRect> for Rect {
    #[inline]
    fn from(r: TcRect) -> Self {
        Rect {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
        }
    }
}

impl From<Rect> for TcRect {
    #[inline]
    fn from(r: Rect) -> Self {
        TcRect {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct TcBarrierEllipse {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub rotation: f64,
    pub line_width: f64,
}

#[repr(C)]
pub struct TcPointBuffer {
    pub ptr: *mut TcPoint,
    pub len: usize,
}

#[repr(C)]
pub struct TcContourBuffer {
    pub points_ptr: *mut TcPoint,
    pub points_len: usize,
    pub counts_ptr: *mut u32,
    pub contour_count: usize,
}

#[repr(C)]
pub struct TcU32Buffer {
    pub ptr: *mut u32,
    pub len: usize,
}

#[repr(C)]
pub struct TcF64Buffer {
    pub ptr: *mut f64,
    pub len: usize,
}

#[repr(C)]
pub struct TcByteBuffer {
    pub ptr: *mut u8,
    pub len: usize,
}

#[repr(C)]
pub struct TcWbDecodeResult {
    pub error_code: u32,
    pub meta_json: TcByteBuffer,
    pub floats: TcF64Buffer,
    pub blob_offsets: *mut usize,
    pub blob_lens: *mut usize,
    pub blob_count: usize,
}

pub struct TcSpatialHashGrid {
    inner: SpatialHashGrid,
}

#[inline]
fn boxed_slice_into_raw<T>(v: Vec<T>) -> (*mut T, usize) {
    if v.is_empty() {
        return (std::ptr::null_mut(), 0);
    }
    let boxed = v.into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut T;
    (ptr, len)
}

#[inline]
unsafe fn free_boxed_slice<T>(ptr: *mut T, len: usize) {
    if !ptr.is_null() && len > 0 {
        let slice_ptr = std::ptr::slice_from_raw_parts_mut(ptr, len);
        drop(unsafe { Box::from_raw(slice_ptr) });
    }
}

/// Safely constructs a slice from raw C pointer + element count.
/// Returns `&[]` if `len == 0`, `ptr` is null or misaligned, or `len * size_of::<T>()` exceeds `isize::MAX`.
#[inline]
unsafe fn slice_from_raw<'a, T>(ptr: *const T, len: usize) -> &'a [T] {
    if len == 0
        || ptr.is_null()
        || !ptr.is_aligned()
        || len
            .checked_mul(std::mem::size_of::<T>())
            .map_or(true, |b| b > isize::MAX as usize)
    {
        &[]
    } else {
        // SAFETY: caller guarantees `ptr` points to at least `len` initialized `T` elements;
        // null, alignment, zero-length, and `isize::MAX` byte-size preconditions are checked above.
        unsafe { slice::from_raw_parts(ptr, len) }
    }
}

#[inline]
unsafe fn points_from_raw(ptr: *const TcPoint, len: usize) -> Vec<Point> {
    unsafe { slice_from_raw(ptr, len) }
        .iter()
        .map(|&p| p.into())
        .collect()
}

#[inline]
fn pack_contours(contours: Vec<Vec<Point>>) -> TcContourBuffer {
    if contours.is_empty() {
        return TcContourBuffer {
            points_ptr: std::ptr::null_mut(),
            points_len: 0,
            counts_ptr: std::ptr::null_mut(),
            contour_count: 0,
        };
    }
    let total_pts: usize = contours.iter().map(|c| c.len()).sum();
    let mut flat_pts = Vec::with_capacity(total_pts);
    let mut counts = Vec::with_capacity(contours.len());
    for c in contours {
        counts.push(c.len() as u32);
        for p in c {
            flat_pts.push(p.into());
        }
    }
    let (points_ptr, points_len) = boxed_slice_into_raw(flat_pts);
    let (counts_ptr, contour_count) = boxed_slice_into_raw(counts);
    TcContourBuffer {
        points_ptr,
        points_len,
        counts_ptr,
        contour_count,
    }
}

// MARK: - Free Functions

#[no_mangle]
pub extern "C" fn tc_free_point_buffer(buf: TcPointBuffer) {
    unsafe { free_boxed_slice(buf.ptr, buf.len) };
}

#[no_mangle]
pub extern "C" fn tc_free_contour_buffer(buf: TcContourBuffer) {
    unsafe {
        free_boxed_slice(buf.points_ptr, buf.points_len);
        free_boxed_slice(buf.counts_ptr, buf.contour_count);
    }
}

#[no_mangle]
pub extern "C" fn tc_free_u32_buffer(buf: TcU32Buffer) {
    unsafe { free_boxed_slice(buf.ptr, buf.len) };
}

#[no_mangle]
pub extern "C" fn tc_free_f64_buffer(buf: TcF64Buffer) {
    unsafe { free_boxed_slice(buf.ptr, buf.len) };
}

#[no_mangle]
pub extern "C" fn tc_free_byte_buffer(buf: TcByteBuffer) {
    unsafe { free_boxed_slice(buf.ptr, buf.len) };
}

#[no_mangle]
pub extern "C" fn tc_free_wb_decode_result(res: TcWbDecodeResult) {
    tc_free_byte_buffer(res.meta_json);
    tc_free_f64_buffer(res.floats);
    unsafe {
        free_boxed_slice(res.blob_offsets, res.blob_count);
        free_boxed_slice(res.blob_lens, res.blob_count);
    }
}

// MARK: - Geometry

#[no_mangle]
pub extern "C" fn tc_simplify_rdp(
    pts_ptr: *const TcPoint,
    pts_len: usize,
    epsilon: f64,
) -> TcPointBuffer {
    let pts = unsafe { points_from_raw(pts_ptr, pts_len) };
    let out: Vec<TcPoint> = simplify_rdp(&pts, epsilon)
        .into_iter()
        .map(Into::into)
        .collect();
    let (ptr, len) = boxed_slice_into_raw(out);
    TcPointBuffer { ptr, len }
}

#[no_mangle]
pub extern "C" fn tc_smooth_catmull_rom(
    pts_ptr: *const TcPoint,
    pts_len: usize,
) -> TcPointBuffer {
    let pts = unsafe { points_from_raw(pts_ptr, pts_len) };
    let out: Vec<TcPoint> = smooth_catmull_rom(&pts)
        .into_iter()
        .map(Into::into)
        .collect();
    let (ptr, len) = boxed_slice_into_raw(out);
    TcPointBuffer { ptr, len }
}

#[no_mangle]
pub extern "C" fn tc_smooth_stroke_points(
    pts_ptr: *const TcPoint,
    pts_len: usize,
    amount: f64,
) -> TcPointBuffer {
    let pts = unsafe { points_from_raw(pts_ptr, pts_len) };
    let out: Vec<TcPoint> = smooth_stroke_points(&pts, amount)
        .into_iter()
        .map(Into::into)
        .collect();
    let (ptr, len) = boxed_slice_into_raw(out);
    TcPointBuffer { ptr, len }
}

#[no_mangle]
pub extern "C" fn tc_stroke_bounds(
    pts_ptr: *const TcPoint,
    pts_len: usize,
    line_width: f64,
    is_sharpie: bool,
    out_rect: *mut TcRect,
) -> bool {
    let pts = unsafe { points_from_raw(pts_ptr, pts_len) };
    match stroke_bounds(&pts, line_width, is_sharpie) {
        Some(r) => {
            if !out_rect.is_null() {
                unsafe { *out_rect = r.into() };
            }
            true
        }
        None => false,
    }
}

#[no_mangle]
pub extern "C" fn tc_point_in_polygon(
    pt: TcPoint,
    poly_ptr: *const TcPoint,
    poly_len: usize,
) -> bool {
    let poly = unsafe { points_from_raw(poly_ptr, poly_len) };
    point_in_polygon(pt.into(), &poly)
}

#[no_mangle]
pub extern "C" fn tc_point_segment_distance_squared(p: TcPoint, a: TcPoint, b: TcPoint) -> f64 {
    point_segment_distance_squared(p.into(), a.into(), b.into())
}

#[no_mangle]
pub extern "C" fn tc_segment_segment_distance_squared(
    p1: TcPoint,
    q1: TcPoint,
    p2: TcPoint,
    q2: TcPoint,
) -> f64 {
    segment_segment_distance_squared(p1.into(), q1.into(), p2.into(), q2.into())
}

#[no_mangle]
pub extern "C" fn tc_constrain_shape_end(start: TcPoint, end: TcPoint, is_line_like: bool) -> TcPoint {
    constrain_shape_end(start.into(), end.into(), is_line_like).into()
}

#[no_mangle]
pub extern "C" fn tc_resized_rect(
    start: TcRect,
    corner: i32,
    dx: f64,
    dy: f64,
    min_size: f64,
    out_rect: *mut TcRect,
) -> bool {
    match resized_rect(start.into(), corner, dx, dy, min_size) {
        Some(r) => {
            if !out_rect.is_null() {
                unsafe { *out_rect = r.into() };
            }
            true
        }
        None => false,
    }
}

#[no_mangle]
pub extern "C" fn tc_resized_free_rect(
    start: TcRect,
    corner: i32,
    dx: f64,
    dy: f64,
    min_size: f64,
    lock_aspect: bool,
    out_rect: *mut TcRect,
) -> bool {
    match resized_free_rect(start.into(), corner, dx, dy, min_size, lock_aspect) {
        Some(r) => {
            if !out_rect.is_null() {
                unsafe { *out_rect = r.into() };
            }
            true
        }
        None => false,
    }
}

#[no_mangle]
pub extern "C" fn tc_normalize_angle(radians: f64) -> f64 {
    normalize_angle(radians)
}

#[no_mangle]
pub extern "C" fn tc_rotate_point(point: TcPoint, pivot: TcPoint, radians: f64) -> TcPoint {
    rotate_point(point.into(), pivot.into(), radians).into()
}

#[no_mangle]
pub extern "C" fn tc_snap_rotation_angle(
    radians: f64,
    snap_to_step: bool,
    step_radians: f64,
    cardinal_threshold: f64,
    out_snapped: *mut bool,
) -> f64 {
    let (angle, snapped) =
        snap_rotation_angle(radians, snap_to_step, step_radians, cardinal_threshold);
    if !out_snapped.is_null() {
        unsafe { *out_snapped = snapped };
    }
    angle
}

#[no_mangle]
pub extern "C" fn tc_recognize_shape(pts_ptr: *const TcPoint, pts_len: usize) -> TcPointBuffer {
    let pts = unsafe { points_from_raw(pts_ptr, pts_len) };
    match recognize_shape(&pts) {
        Some(recognized) => {
            let out: Vec<TcPoint> = recognized.into_iter().map(Into::into).collect();
            let (ptr, len) = boxed_slice_into_raw(out);
            TcPointBuffer { ptr, len }
        }
        None => TcPointBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        },
    }
}

#[no_mangle]
pub extern "C" fn tc_erase_strokes_ops(
    strokes_pts: *const TcPoint,
    strokes_pts_len: usize,
    stroke_pt_counts: *const u32,
    stroke_widths: *const f64,
    stroke_flags: *const u8,
    stroke_count: usize,
    eraser_pts: *const TcPoint,
    eraser_len: usize,
    eraser_line_width: f64,
    mode: u8,
    target: u8,
    grid_or_null: *mut TcSpatialHashGrid,
) -> TcF64Buffer {
    let counts = unsafe { slice_from_raw(stroke_pt_counts, stroke_count) };
    if stroke_count > 0 && counts.len() != stroke_count {
        return TcF64Buffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        };
    }
    let raw_pts = unsafe { slice_from_raw(strokes_pts, strokes_pts_len) };
    if strokes_pts_len > 0 && raw_pts.is_empty() {
        return TcF64Buffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        };
    }
    let used_pts = counts
        .iter()
        .fold(0usize, |acc, &c| acc.saturating_add(c as usize))
        .min(raw_pts.len());
    let flat_pts: Vec<Point> = raw_pts[..used_pts].iter().map(|&p| p.into()).collect();
    let widths = unsafe { slice_from_raw(stroke_widths, stroke_count) };
    let flags = unsafe { slice_from_raw(stroke_flags, stroke_count) };
    let eraser = unsafe { points_from_raw(eraser_pts, eraser_len) };

    let mut descriptors = Vec::with_capacity(counts.len());
    let mut offset = 0usize;
    for (i, &raw_count) in counts.iter().enumerate() {
        let count = raw_count as usize;
        let safe_off = offset.min(flat_pts.len());
        let end = safe_off
            .checked_add(count)
            .map_or(flat_pts.len(), |e| e.min(flat_pts.len()));
        let f = flags.get(i).copied().unwrap_or(0);
        descriptors.push(StrokeDescriptor {
            points: &flat_pts[safe_off..end],
            line_width: widths.get(i).copied().unwrap_or(2.0),
            is_eraser: (f & 0x01) != 0,
            is_sharpie: (f & 0x02) != 0,
            is_highlighter: (f & 0x04) != 0,
        });
        offset = end;
    }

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
    let grid_ref = if grid_or_null.is_null() {
        None
    } else {
        Some(unsafe { &mut (*grid_or_null).inner })
    };

    let ops = erase_strokes_ops(
        &descriptors,
        &eraser,
        eraser_line_width,
        erase_mode,
        erase_target,
        grid_ref,
    );
    let (ptr, len) = boxed_slice_into_raw(ops);
    TcF64Buffer { ptr, len }
}

#[no_mangle]
pub extern "C" fn tc_erase_fills_kept_indices(
    fills_pts: *const TcPoint,
    fills_pts_len: usize,
    contour_pt_counts: *const u32,
    fill_contour_counts: *const u32,
    fill_count: usize,
    eraser_pts: *const TcPoint,
    eraser_len: usize,
    eraser_line_width: f64,
    target: u8,
) -> TcU32Buffer {
    let f_counts = unsafe { slice_from_raw(fill_contour_counts, fill_count) };
    if fill_count > 0 && f_counts.len() != fill_count {
        let kept: Vec<u32> = (0..fill_count).filter_map(|i| u32::try_from(i).ok()).collect();
        let (ptr, len) = boxed_slice_into_raw(kept);
        return TcU32Buffer { ptr, len };
    }
    let Some(total_contours) = f_counts
        .iter()
        .try_fold(0usize, |acc, &c| acc.checked_add(c as usize))
    else {
        let kept: Vec<u32> = (0..f_counts.len()).filter_map(|i| u32::try_from(i).ok()).collect();
        let (ptr, len) = boxed_slice_into_raw(kept);
        return TcU32Buffer { ptr, len };
    };
    let c_counts = unsafe { slice_from_raw(contour_pt_counts, total_contours) };
    let raw_pts = unsafe { slice_from_raw(fills_pts, fills_pts_len) };
    let used_pts = c_counts
        .iter()
        .fold(0usize, |acc, &c| acc.saturating_add(c as usize))
        .min(raw_pts.len());
    let flat_pts: Vec<Point> = raw_pts[..used_pts].iter().map(|&p| p.into()).collect();
    let eraser = unsafe { points_from_raw(eraser_pts, eraser_len) };

    let mut fills: Vec<Vec<Vec<Point>>> = Vec::with_capacity(f_counts.len());
    let mut pt_off = 0usize;
    let mut c_off = 0usize;
    for &cc in f_counts {
        let cc_usize = (cc as usize).min(c_counts.len().saturating_sub(c_off));
        let mut contours = Vec::with_capacity(cc_usize);
        for _ in 0..cc_usize {
            let pc = c_counts.get(c_off).copied().unwrap_or(0) as usize;
            c_off = c_off.saturating_add(1);
            let safe_off = pt_off.min(flat_pts.len());
            let end = safe_off
                .checked_add(pc)
                .map_or(flat_pts.len(), |e| e.min(flat_pts.len()));
            contours.push(flat_pts[safe_off..end].to_vec());
            pt_off = end;
        }
        fills.push(contours);
    }

    let erase_target = match target {
        1 => EraseTarget::Pen,
        2 => EraseTarget::Sharpie,
        3 => EraseTarget::Highlighter,
        4 => EraseTarget::Fill,
        _ => EraseTarget::All,
    };

    let kept: Vec<u32> = erase_fills_kept_indices(&fills, &eraser, eraser_line_width, erase_target)
        .into_iter()
        .map(|i| i as u32)
        .collect();
    let (ptr, len) = boxed_slice_into_raw(kept);
    TcU32Buffer { ptr, len }
}

// MARK: - Spatial Hash Grid

#[no_mangle]
pub extern "C" fn tc_spatial_grid_new(cell_size: f64) -> *mut TcSpatialHashGrid {
    Box::into_raw(Box::new(TcSpatialHashGrid {
        inner: SpatialHashGrid::new(cell_size),
    }))
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_free(grid: *mut TcSpatialHashGrid) {
    if !grid.is_null() {
        drop(unsafe { Box::from_raw(grid) });
    }
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_invalidate(grid: *mut TcSpatialHashGrid) {
    if !grid.is_null() {
        unsafe { (*grid).inner.invalidate() };
    }
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_rebuild(
    grid: *mut TcSpatialHashGrid,
    bounds_ptr: *const TcRect,
    count: usize,
) {
    if grid.is_null() {
        return;
    }
    let rects: Vec<Rect> = unsafe { slice_from_raw(bounds_ptr, count) }
        .iter()
        .map(|&r| r.into())
        .collect();
    unsafe { (*grid).inner.rebuild(&rects) };
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_append(
    grid: *mut TcSpatialHashGrid,
    bounds_ptr: *const TcRect,
    count: usize,
) {
    if grid.is_null() {
        return;
    }
    let rects: Vec<Rect> = unsafe { slice_from_raw(bounds_ptr, count) }
        .iter()
        .map(|&r| r.into())
        .collect();
    unsafe { (*grid).inner.append_bounds(&rects) };
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_bounds_at(
    grid: *const TcSpatialHashGrid,
    index: usize,
    out_rect: *mut TcRect,
) -> bool {
    if grid.is_null() {
        return false;
    }
    match unsafe { (*grid).inner.bounds_at(index) } {
        Some(r) => {
            if !out_rect.is_null() {
                unsafe { *out_rect = r.into() };
            }
            true
        }
        None => false,
    }
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_count(grid: *const TcSpatialHashGrid) -> usize {
    if grid.is_null() {
        0
    } else {
        unsafe { (*grid).inner.count() }
    }
}

#[no_mangle]
pub extern "C" fn tc_spatial_grid_query(
    grid: *mut TcSpatialHashGrid,
    rect: TcRect,
) -> TcU32Buffer {
    if grid.is_null() {
        return TcU32Buffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        };
    }
    let indices: Vec<u32> = unsafe { (*grid).inner.query_indices(rect.into()) }
        .into_iter()
        .map(|i| i as u32)
        .collect();
    let (ptr, len) = boxed_slice_into_raw(indices);
    TcU32Buffer { ptr, len }
}

// MARK: - Flood Fill

#[no_mangle]
pub extern "C" fn tc_compute_fill_contours(
    tap_point: TcPoint,
    region: TcRect,
    gap_tolerance: f64,
    has_clip_bounds: bool,
    clip_bounds: TcRect,
    poly_pts: *const TcPoint,
    poly_pts_len: usize,
    poly_counts: *const u32,
    poly_widths: *const f64,
    poly_modes: *const u8,
    poly_count: usize,
    ellipses: *const TcBarrierEllipse,
    ellipse_count: usize,
) -> TcContourBuffer {
    let empty_contours = || TcContourBuffer {
        points_ptr: std::ptr::null_mut(),
        points_len: 0,
        counts_ptr: std::ptr::null_mut(),
        contour_count: 0,
    };
    let counts = unsafe { slice_from_raw(poly_counts, poly_count) };
    if poly_count > 0 && counts.len() != poly_count {
        return empty_contours();
    }
    let raw_pts = unsafe { slice_from_raw(poly_pts, poly_pts_len) };
    if poly_pts_len > 0 && raw_pts.is_empty() {
        return empty_contours();
    }
    let Some(total_pts) = counts
        .iter()
        .try_fold(0usize, |acc, &c| acc.checked_add(c as usize))
    else {
        return empty_contours();
    };
    if total_pts > raw_pts.len() {
        return empty_contours();
    }
    let flat_pts: Vec<Point> = raw_pts[..total_pts].iter().map(|&p| p.into()).collect();
    let widths = unsafe { slice_from_raw(poly_widths, poly_count) };
    let modes = unsafe { slice_from_raw(poly_modes, poly_count) };

    let mut polylines = Vec::with_capacity(counts.len());
    let mut off = 0usize;
    for (i, &raw_count) in counts.iter().enumerate() {
        let c = raw_count as usize;
        let Some(end) = off.checked_add(c) else {
            return empty_contours();
        };
        if end > flat_pts.len() {
            return empty_contours();
        }
        let mode = match modes.get(i).copied().unwrap_or(0) {
            1 => BarrierCurveMode::ClosedPolygon,
            2 => BarrierCurveMode::CatmullRomStroke,
            3 => BarrierCurveMode::QuadSplineStroke,
            4 => BarrierCurveMode::CubicBezier,
            _ => BarrierCurveMode::Polyline,
        };
        polylines.push(BarrierPolyline {
            mode,
            line_width: widths.get(i).copied().unwrap_or(1.5),
            points: &flat_pts[off..end],
        });
        off = end;
    }

    let ell_list: Vec<BarrierEllipse> = unsafe { slice_from_raw(ellipses, ellipse_count) }
        .iter()
        .map(|e| BarrierEllipse {
            cx: e.cx,
            cy: e.cy,
            rx: e.rx,
            ry: e.ry,
            rotation: e.rotation,
            line_width: e.line_width,
        })
        .collect();

    let clip = if has_clip_bounds {
        Some(clip_bounds.into())
    } else {
        None
    };

    match compute_fill_contours(
        tap_point.into(),
        region.into(),
        gap_tolerance,
        clip,
        &polylines,
        &ell_list,
    ) {
        Some(contours) => pack_contours(contours),
        None => TcContourBuffer {
            points_ptr: std::ptr::null_mut(),
            points_len: 0,
            counts_ptr: std::ptr::null_mut(),
            contour_count: 0,
        },
    }
}

#[no_mangle]
pub extern "C" fn tc_subtract_fill_contours(
    existing_pts: *const TcPoint,
    existing_pts_len: usize,
    existing_counts: *const u32,
    existing_count: usize,
    cut_pts: *const TcPoint,
    cut_pts_len: usize,
    cut_counts: *const u32,
    cut_count: usize,
    out_status: *mut u8,
) -> TcContourBuffer {
    if !out_status.is_null() {
        unsafe { *out_status = 0 };
    }
    let e_counts = unsafe { slice_from_raw(existing_counts, existing_count) };
    if existing_count > 0 && e_counts.len() != existing_count {
        return pack_contours(Vec::new());
    }
    let raw_e_pts = unsafe { slice_from_raw(existing_pts, existing_pts_len) };
    if existing_pts_len > 0 && raw_e_pts.is_empty() {
        return pack_contours(Vec::new());
    }
    let Some(e_total) = e_counts
        .iter()
        .try_fold(0usize, |acc, &c| acc.checked_add(c as usize))
    else {
        return pack_contours(Vec::new());
    };
    if e_total > raw_e_pts.len() {
        return pack_contours(Vec::new());
    }
    let e_pts: Vec<Point> = raw_e_pts[..e_total].iter().map(|&p| p.into()).collect();

    let c_counts = unsafe { slice_from_raw(cut_counts, cut_count) };
    if cut_count > 0 && c_counts.len() != cut_count {
        return pack_contours(Vec::new());
    }
    let raw_c_pts = unsafe { slice_from_raw(cut_pts, cut_pts_len) };
    if cut_pts_len > 0 && raw_c_pts.is_empty() {
        return pack_contours(Vec::new());
    }
    let Some(c_total) = c_counts
        .iter()
        .try_fold(0usize, |acc, &c| acc.checked_add(c as usize))
    else {
        return pack_contours(Vec::new());
    };
    if c_total > raw_c_pts.len() {
        return pack_contours(Vec::new());
    }
    let c_pts: Vec<Point> = raw_c_pts[..c_total].iter().map(|&p| p.into()).collect();

    let mut existing = Vec::with_capacity(e_counts.len());
    let mut off = 0usize;
    for &c in e_counts {
        let Some(end) = off.checked_add(c as usize) else {
            return pack_contours(Vec::new());
        };
        if end > e_pts.len() {
            return pack_contours(Vec::new());
        }
        existing.push(e_pts[off..end].to_vec());
        off = end;
    }

    let mut cut = Vec::with_capacity(c_counts.len());
    let mut off = 0usize;
    for &c in c_counts {
        let Some(end) = off.checked_add(c as usize) else {
            return pack_contours(Vec::new());
        };
        if end > c_pts.len() {
            return pack_contours(Vec::new());
        }
        cut.push(c_pts[off..end].to_vec());
        off = end;
    }

    match subtract_fill_contours(&existing, &cut) {
        SubtractFillResult::Unchanged => {
            if !out_status.is_null() {
                unsafe { *out_status = 0 };
            }
            pack_contours(Vec::new())
        }
        SubtractFillResult::Empty => {
            if !out_status.is_null() {
                unsafe { *out_status = 1 };
            }
            pack_contours(Vec::new())
        }
        SubtractFillResult::Contours(contours) => {
            if !out_status.is_null() {
                unsafe { *out_status = 2 };
            }
            pack_contours(contours)
        }
    }
}

// MARK: - TBWB Binary Codec

#[no_mangle]
pub extern "C" fn tc_is_binary_wb(ptr: *const u8, len: usize) -> bool {
    let bytes = unsafe { slice_from_raw(ptr, len) };
    is_binary_wb(bytes)
}

#[no_mangle]
pub extern "C" fn tc_encode_wb(
    meta_json_ptr: *const u8,
    meta_json_len: usize,
    floats_ptr: *const f64,
    floats_len: usize,
    blob_ptrs: *const *const u8,
    blob_lens: *const usize,
    blob_count: usize,
    out_bytes: *mut TcByteBuffer,
) -> u32 {
    if out_bytes.is_null() {
        return CodecError::InvalidInput as u32;
    }
    let meta_slice = unsafe { slice_from_raw(meta_json_ptr, meta_json_len) };
    if meta_json_len > 0 && meta_slice.is_empty() {
        return CodecError::InvalidInput as u32;
    }
    let Ok(meta) = serde_json::from_slice::<WbMetaDoc>(meta_slice) else {
        return CodecError::InvalidInput as u32;
    };
    let floats = unsafe { slice_from_raw(floats_ptr, floats_len) };
    if floats_len > 0 && floats.is_empty() {
        return CodecError::InvalidInput as u32;
    }
    let doc = match WbDocument::from_meta_and_floats(meta, floats) {
        Ok(d) => d,
        Err(err) => return err as u32,
    };

    let ptrs = unsafe { slice_from_raw(blob_ptrs, blob_count) };
    let lens = unsafe { slice_from_raw(blob_lens, blob_count) };
    if blob_count > 0 && (ptrs.len() != blob_count || lens.len() != blob_count) {
        return CodecError::InvalidInput as u32;
    }
    let mut blobs: Vec<&[u8]> = Vec::with_capacity(blob_count);
    for i in 0..blob_count {
        let b = unsafe { slice_from_raw(ptrs[i], lens[i]) };
        if lens[i] > 0 && b.is_empty() {
            return CodecError::InvalidInput as u32;
        }
        blobs.push(b);
    }

    match encode_wb(&doc, &blobs) {
        Ok(encoded) => {
            let (ptr, len) = boxed_slice_into_raw(encoded);
            unsafe {
                *out_bytes = TcByteBuffer { ptr, len };
            }
            0
        }
        Err(err) => err as u32,
    }
}

#[no_mangle]
pub extern "C" fn tc_decode_wb(data_ptr: *const u8, data_len: usize) -> TcWbDecodeResult {
    let empty_err = |code: u32| TcWbDecodeResult {
        error_code: code,
        meta_json: TcByteBuffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        },
        floats: TcF64Buffer {
            ptr: std::ptr::null_mut(),
            len: 0,
        },
        blob_offsets: std::ptr::null_mut(),
        blob_lens: std::ptr::null_mut(),
        blob_count: 0,
    };

    let data = unsafe { slice_from_raw(data_ptr, data_len) };
    if data_len > 0 && data.is_empty() {
        return empty_err(CodecError::InvalidInput as u32);
    }
    let base_addr = data.as_ptr() as usize;
    match decode_wb(data) {
        Ok(decoded) => {
            let crate::wb_codec::DecodedWb { document, blobs } = decoded;
            let (meta, floats) = document.into_meta_and_floats();
            let Ok(json_bytes) = serde_json::to_vec(&meta) else {
                return empty_err(CodecError::InvalidInput as u32);
            };
            let mut offsets = Vec::with_capacity(blobs.len());
            let mut lens = Vec::with_capacity(blobs.len());
            for b in &blobs {
                offsets.push((b.as_ptr() as usize) - base_addr);
                lens.push(b.len());
            }
            let (j_ptr, j_len) = boxed_slice_into_raw(json_bytes);
            let (f_ptr, f_len) = boxed_slice_into_raw(floats);
            let (off_ptr, blob_count) = boxed_slice_into_raw(offsets);
            let (len_ptr, _) = boxed_slice_into_raw(lens);
            TcWbDecodeResult {
                error_code: 0,
                meta_json: TcByteBuffer {
                    ptr: j_ptr,
                    len: j_len,
                },
                floats: TcF64Buffer {
                    ptr: f_ptr,
                    len: f_len,
                },
                blob_offsets: off_ptr,
                blob_lens: len_ptr,
                blob_count,
            }
        }
        Err(err) => empty_err(err as u32),
    }
}
