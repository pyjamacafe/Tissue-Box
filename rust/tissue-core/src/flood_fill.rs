use std::f64::consts::PI;

use crate::geometry::{point_segment_distance_squared, simplify_rdp, smooth_catmull_rom, Point, Rect};

const MAX_GRID_DIMENSION: f64 = 1024.0;
const MAX_FLATTEN_DEPTH: u8 = 12;

#[inline]
fn is_finite_point(p: Point) -> bool {
    p.x.is_finite() && p.y.is_finite()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarrierCurveMode {
    Polyline = 0,
    ClosedPolygon = 1,
    CatmullRomStroke = 2,
    QuadSplineStroke = 3,
    CubicBezier = 4,
}

#[derive(Debug, Clone)]
pub struct BarrierPolyline<'a> {
    pub mode: BarrierCurveMode,
    pub line_width: f64,
    pub points: &'a [Point],
}

#[derive(Debug, Clone, Copy)]
pub struct BarrierEllipse {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub rotation: f64,
    pub line_width: f64,
}

fn flatten_cubic_segment(
    p0: Point,
    p1: Point,
    p2: Point,
    p3: Point,
    tol_sq: f64,
    depth: u8,
    out: &mut Vec<Point>,
) {
    if !is_finite_point(p0) || !is_finite_point(p1) || !is_finite_point(p2) || !is_finite_point(p3)
    {
        if is_finite_point(p3) {
            out.push(p3);
        }
        return;
    }
    // Subdivide adaptively via de Casteljau when control points deviate from chord p0->p3
    let d1 = point_segment_distance_squared(p1, p0, p3);
    let d2 = point_segment_distance_squared(p2, p0, p3);
    if !d1.is_finite() || !d2.is_finite() {
        if is_finite_point(p3) {
            out.push(p3);
        }
        return;
    }
    if depth >= MAX_FLATTEN_DEPTH || out.len() > 8192 || (d1 <= tol_sq && d2 <= tol_sq) {
        if is_finite_point(p3) {
            out.push(p3);
        }
        return;
    }
    let m01 = Point::new((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
    let m12 = Point::new((p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5);
    let m23 = Point::new((p2.x + p3.x) * 0.5, (p2.y + p3.y) * 0.5);
    let m012 = Point::new((m01.x + m12.x) * 0.5, (m01.y + m12.y) * 0.5);
    let m123 = Point::new((m12.x + m23.x) * 0.5, (m12.y + m23.y) * 0.5);
    let mid = Point::new((m012.x + m123.x) * 0.5, (m012.y + m123.y) * 0.5);
    if !is_finite_point(mid) {
        if is_finite_point(p3) {
            out.push(p3);
        }
        return;
    }
    flatten_cubic_segment(p0, m01, m012, mid, tol_sq, depth + 1, out);
    flatten_cubic_segment(mid, m123, m23, p3, tol_sq, depth + 1, out);
}

fn flatten_quad_segment(
    p0: Point,
    pc: Point,
    p1: Point,
    tol_sq: f64,
    depth: u8,
    out: &mut Vec<Point>,
) {
    if !is_finite_point(p0) || !is_finite_point(pc) || !is_finite_point(p1) {
        if is_finite_point(p1) {
            out.push(p1);
        }
        return;
    }
    let d = point_segment_distance_squared(pc, p0, p1);
    if !d.is_finite() || depth >= MAX_FLATTEN_DEPTH || out.len() > 8192 || d <= tol_sq {
        if is_finite_point(p1) {
            out.push(p1);
        }
        return;
    }
    let m0 = Point::new((p0.x + pc.x) * 0.5, (p0.y + pc.y) * 0.5);
    let m1 = Point::new((pc.x + p1.x) * 0.5, (pc.y + p1.y) * 0.5);
    let mid = Point::new((m0.x + m1.x) * 0.5, (m0.y + m1.y) * 0.5);
    if !is_finite_point(mid) {
        if is_finite_point(p1) {
            out.push(p1);
        }
        return;
    }
    flatten_quad_segment(p0, m0, mid, tol_sq, depth + 1, out);
    flatten_quad_segment(mid, m1, p1, tol_sq, depth + 1, out);
}

fn flatten_cubic_sequence(pts: &[Point], tol_sq: f64) -> Vec<Point> {
    if pts.len() < 4 {
        return pts.iter().copied().filter(|&p| is_finite_point(p)).collect();
    }
    let mut out = Vec::with_capacity(pts.len() * 3);
    if is_finite_point(pts[0]) {
        out.push(pts[0]);
    }
    let mut cur = pts[0];
    let mut i = 1;
    while i + 2 < pts.len() {
        flatten_cubic_segment(cur, pts[i], pts[i + 1], pts[i + 2], tol_sq, 0, &mut out);
        cur = pts[i + 2];
        i += 3;
    }
    while i < pts.len() {
        if is_finite_point(pts[i]) {
            out.push(pts[i]);
        }
        i += 1;
    }
    out
}

fn flatten_barrier_polyline(item: &BarrierPolyline<'_>, tol_canvas: f64) -> Vec<Point> {
    let pts = item.points;
    if pts.len() < 2 {
        return pts.iter().copied().filter(|&p| is_finite_point(p)).collect();
    }
    let tol_sq = (tol_canvas * tol_canvas).max(1e-4);
    match item.mode {
        BarrierCurveMode::Polyline => pts.iter().copied().filter(|&p| is_finite_point(p)).collect(),
        BarrierCurveMode::ClosedPolygon => {
            let mut out: Vec<Point> = pts.iter().copied().filter(|&p| is_finite_point(p)).collect();
            if let Some(&first) = out.first() {
                out.push(first);
            }
            out
        }
        BarrierCurveMode::CatmullRomStroke => {
            if pts.len() >= 3 {
                let smoothed = smooth_catmull_rom(pts);
                if smoothed.len() >= 4 {
                    return flatten_cubic_sequence(&smoothed, tol_sq);
                }
            }
            pts.iter().copied().filter(|&p| is_finite_point(p)).collect()
        }
        BarrierCurveMode::QuadSplineStroke => {
            let mut out = Vec::with_capacity(pts.len() * 2);
            if is_finite_point(pts[0]) {
                out.push(pts[0]);
            }
            let mut cur = pts[0];
            let mut prev = pts[0];
            for &pt in pts.iter().skip(1) {
                let mid = Point::new((prev.x + pt.x) * 0.5, (prev.y + pt.y) * 0.5);
                flatten_quad_segment(cur, prev, mid, tol_sq, 0, &mut out);
                cur = mid;
                prev = pt;
            }
            if is_finite_point(prev) {
                out.push(prev);
            }
            out
        }
        BarrierCurveMode::CubicBezier => flatten_cubic_sequence(pts, tol_sq),
    }
}

#[inline]
fn rasterize_capsule_segment(
    barrier: &mut [u8],
    w: usize,
    h: usize,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    radius_px: f64,
) {
    if !ax.is_finite()
        || !ay.is_finite()
        || !bx.is_finite()
        || !by.is_finite()
        || !radius_px.is_finite()
        || radius_px < 0.0
    {
        return;
    }
    let eff_r = radius_px + 0.25;
    let r_sq = eff_r * eff_r;
    if !r_sq.is_finite() {
        return;
    }
    let min_x = ((ax.min(bx) - eff_r).floor() as isize).max(0) as usize;
    let max_x = ((ax.max(bx) + eff_r).ceil() as isize).min(w as isize - 1);
    let min_y = ((ay.min(by) - eff_r).floor() as isize).max(0) as usize;
    let max_y = ((ay.max(by) + eff_r).ceil() as isize).min(h as isize - 1);
    if max_x < min_x as isize || max_y < min_y as isize {
        return;
    }
    let max_x = max_x as usize;
    let max_y = max_y as usize;

    let abx = bx - ax;
    let aby = by - ay;
    let seg_len = abx.hypot(aby);
    if !seg_len.is_finite() {
        return;
    }
    let (ux, uy) = if seg_len > 0.0 {
        (abx / seg_len, aby / seg_len)
    } else {
        (0.0, 0.0)
    };

    for y in min_y..=max_y {
        let py = y as f64 + 0.5;
        let row = y * w;
        for x in min_x..=max_x {
            if barrier[row + x] != 0 {
                continue;
            }
            let px = x as f64 + 0.5;
            let dist_sq = if seg_len <= 0.0 {
                let dx = px - ax;
                let dy = py - ay;
                dx * dx + dy * dy
            } else {
                let proj = ((px - ax) * ux + (py - ay) * uy).clamp(0.0, seg_len);
                let cx = ax + proj * ux;
                let cy = ay + proj * uy;
                let dx = px - cx;
                let dy = py - cy;
                dx * dx + dy * dy
            };
            if dist_sq <= r_sq {
                barrier[row + x] = 255;
            }
        }
    }
}

fn rasterize_polyline_pixels(
    barrier: &mut [u8],
    w: usize,
    h: usize,
    pts: &[Point],
    region: Rect,
    grid_scale: f64,
    radius_px: f64,
) {
    if pts.is_empty() {
        return;
    }
    if pts.len() == 1 {
        let ax = (pts[0].x - region.x) * grid_scale;
        let ay = (pts[0].y - region.y) * grid_scale;
        rasterize_capsule_segment(barrier, w, h, ax, ay, ax, ay, radius_px);
        return;
    }
    for win in pts.windows(2) {
        let ax = (win[0].x - region.x) * grid_scale;
        let ay = (win[0].y - region.y) * grid_scale;
        let bx = (win[1].x - region.x) * grid_scale;
        let by = (win[1].y - region.y) * grid_scale;
        rasterize_capsule_segment(barrier, w, h, ax, ay, bx, by, radius_px);
    }
}

fn rasterize_ellipse_pixels(
    barrier: &mut [u8],
    w: usize,
    h: usize,
    ell: &BarrierEllipse,
    region: Rect,
    grid_scale: f64,
    extra_width: f64,
) {
    if !ell.cx.is_finite()
        || !ell.cy.is_finite()
        || !ell.rx.is_finite()
        || !ell.ry.is_finite()
        || !ell.rotation.is_finite()
        || !ell.line_width.is_finite()
        || ell.rx < 0.0
        || ell.ry < 0.0
    {
        return;
    }
    let line_w = (ell.line_width.max(0.0) + extra_width).max(1.5 / grid_scale);
    let radius_px = (line_w * 0.5) * grid_scale;
    let perimeter_px = PI * (ell.rx + ell.ry).max(1.0) * grid_scale;
    let steps = (perimeter_px * 0.5).ceil().clamp(32.0, 180.0) as usize;
    let cos_r = ell.rotation.cos();
    let sin_r = ell.rotation.sin();

    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let theta = (i as f64 / steps as f64) * 2.0 * PI;
        let lx = ell.rx * theta.cos();
        let ly = ell.ry * theta.sin();
        let wx = ell.cx + lx * cos_r - ly * sin_r;
        let wy = ell.cy + lx * sin_r + ly * cos_r;
        pts.push(Point::new(wx, wy));
    }
    rasterize_polyline_pixels(barrier, w, h, &pts, region, grid_scale, radius_px);
}

fn find_open_seed(
    raw_x: isize,
    raw_y: isize,
    barrier: &[u8],
    w: usize,
    h: usize,
) -> Option<(usize, usize)> {
    let wi = w as isize;
    let hi = h as isize;
    if raw_x > 0 && raw_x < wi - 1 && raw_y > 0 && raw_y < hi - 1 {
        let ux = raw_x as usize;
        let uy = raw_y as usize;
        if barrier[uy * w + ux] < 64 {
            return Some((ux, uy));
        }
    }
    for r in 1..=4isize {
        for dy in -r..=r {
            for dx in -r..=r {
                if dx.abs() != r && dy.abs() != r {
                    continue;
                }
                let nx = raw_x + dx;
                let ny = raw_y + dy;
                if nx > 0 && nx < wi - 1 && ny > 0 && ny < hi - 1 {
                    let ux = nx as usize;
                    let uy = ny as usize;
                    if barrier[uy * w + ux] < 64 {
                        return Some((ux, uy));
                    }
                }
            }
        }
    }
    None
}

fn dilate_separable(src: &[u8], w: usize, h: usize, r: usize) -> Vec<u8> {
    let mut horiz = vec![0u8; w * h];
    for y in 1..(h - 1) {
        let row = y * w;
        let mut count: usize = 0;
        for x in 1..(w - 1).min(1 + r) {
            count += src[row + x] as usize;
        }
        for x in 1..(w - 1) {
            let add_x = x + r;
            if add_x < w - 1 {
                count += src[row + add_x] as usize;
            }
            if x > r {
                let rem_x = x - r - 1;
                if rem_x >= 1 {
                    count -= src[row + rem_x] as usize;
                }
            }
            if count > 0 {
                horiz[row + x] = 1;
            }
        }
    }

    let mut dst = vec![0u8; w * h];
    for x in 1..(w - 1) {
        let mut count: usize = 0;
        for y in 1..(h - 1).min(1 + r) {
            count += horiz[y * w + x] as usize;
        }
        for y in 1..(h - 1) {
            let add_y = y + r;
            if add_y < h - 1 {
                count += horiz[add_y * w + x] as usize;
            }
            if y > r {
                let rem_y = y - r - 1;
                if rem_y >= 1 {
                    count -= horiz[rem_y * w + x] as usize;
                }
            }
            if count > 0 {
                dst[y * w + x] = 1;
            }
        }
    }
    dst
}

fn trace_contours(mask: &[u8], w: usize, h: usize) -> Vec<Vec<(usize, usize)>> {
    let stride = w + 1;
    let total_verts = stride * (h + 1);
    let mut edges = vec![0u8; total_verts];
    let mut min_vert_idx = total_verts;
    let mut max_vert_idx: Option<usize> = None;

    for y in 1..(h - 1) {
        let row = y * w;
        let v_row = y * stride;
        let v_next_row = v_row + stride;
        for x in 1..(w - 1) {
            if mask[row + x] == 0 {
                continue;
            }
            if mask[(y - 1) * w + x] == 0 {
                let vi = v_row + x;
                edges[vi] |= 1 << 0; // East
                min_vert_idx = min_vert_idx.min(vi);
                max_vert_idx = Some(max_vert_idx.map_or(vi, |m| m.max(vi)));
            }
            if mask[row + x + 1] == 0 {
                let vi = v_row + x + 1;
                edges[vi] |= 1 << 1; // South
                min_vert_idx = min_vert_idx.min(vi);
                max_vert_idx = Some(max_vert_idx.map_or(vi, |m| m.max(vi)));
            }
            if mask[(y + 1) * w + x] == 0 {
                let vi = v_next_row + x + 1;
                edges[vi] |= 1 << 2; // West
                min_vert_idx = min_vert_idx.min(vi);
                max_vert_idx = Some(max_vert_idx.map_or(vi, |m| m.max(vi)));
            }
            if mask[row + x - 1] == 0 {
                let vi = v_next_row + x;
                edges[vi] |= 1 << 3; // North
                min_vert_idx = min_vert_idx.min(vi);
                max_vert_idx = Some(max_vert_idx.map_or(vi, |m| m.max(vi)));
            }
        }
    }

    let Some(max_vi) = max_vert_idx else {
        return Vec::new();
    };
    if min_vert_idx > max_vi {
        return Vec::new();
    }

    let mut loops = Vec::new();
    let mut scan_idx = min_vert_idx;
    while scan_idx <= max_vi {
        if edges[scan_idx] == 0 {
            scan_idx += 1;
            continue;
        }
        let start_idx = scan_idx;
        let start_x = start_idx % stride;
        let start_y = start_idx / stride;
        let mut loop_pts = vec![(start_x, start_y)];
        let mut curr_idx = start_idx;
        let mut curr_x = start_x;
        let mut curr_y = start_y;
        let mut prev_dir: i32 = -1;

        loop {
            let bits = edges[curr_idx];
            if bits == 0 {
                break;
            }
            let dir: u32 = if (bits & (bits - 1)) == 0 || prev_dir < 0 {
                bits.trailing_zeros()
            } else {
                let right_dir = ((prev_dir + 1) & 3) as u32;
                if (bits & (1u8 << right_dir)) != 0 {
                    right_dir
                } else {
                    bits.trailing_zeros()
                }
            };
            edges[curr_idx] = bits & !(1u8 << dir);

            let (next_idx, next_x, next_y) = match dir {
                0 => (curr_idx + 1, curr_x + 1, curr_y),
                1 => (curr_idx + stride, curr_x, curr_y + 1),
                2 => (curr_idx - 1, curr_x - 1, curr_y),
                _ => (curr_idx - stride, curr_x, curr_y - 1),
            };

            if next_idx == start_idx {
                break;
            }
            let next_pt = (next_x, next_y);
            if loop_pts.len() >= 2 && dir as i32 == prev_dir {
                *loop_pts.last_mut().unwrap() = next_pt;
            } else {
                loop_pts.push(next_pt);
            }
            prev_dir = dir as i32;
            curr_idx = next_idx;
            curr_x = next_x;
            curr_y = next_y;
        }

        if loop_pts.len() >= 3 {
            loops.push(loop_pts);
        }
    }
    loops
}

fn chaikin_closed(pts: &[Point], max_inset: f64) -> Vec<Point> {
    let n = pts.len();
    if n < 3 {
        return pts.to_vec();
    }
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let p0 = pts[i];
        let p1 = pts[(i + 1) % n];
        let dx = p1.x - p0.x;
        let dy = p1.y - p0.y;
        let len = dx.hypot(dy);
        if len <= 1e-6 {
            out.push(p0);
            continue;
        }
        let t = (max_inset / len).min(0.25);
        out.push(Point::new(p0.x + dx * t, p0.y + dy * t));
        out.push(Point::new(p1.x - dx * t, p1.y - dy * t));
    }
    out
}

fn vectorize_mask_contours(
    mask: &[u8],
    pw: usize,
    ph: usize,
    origin_x: f64,
    origin_y: f64,
    grid_scale: f64,
    clip_bounds: Option<Rect>,
) -> Option<Vec<Vec<Point>>> {
    let grid_loops = trace_contours(mask, pw, ph);
    if grid_loops.is_empty() {
        return None;
    }
    let inv_scale = 1.0 / grid_scale;
    let mut contours = Vec::with_capacity(grid_loops.len());
    for g_loop in grid_loops {
        let mut pts: Vec<Point> = g_loop
            .into_iter()
            .map(|(gx, gy)| Point::new(origin_x + gx as f64 * inv_scale, origin_y + gy as f64 * inv_scale))
            .collect();
        if pts.len() >= 4 {
            pts = chaikin_closed(&pts, 0.5 * inv_scale);
        }
        if pts.len() > 4 {
            let mut closed = Vec::with_capacity(pts.len() + 1);
            closed.extend_from_slice(&pts);
            closed.push(pts[0]);
            let mut simplified = simplify_rdp(&closed, (0.45f64).max(0.7 * inv_scale));
            if simplified.len() > 1 && simplified.last() == simplified.first() {
                simplified.pop();
            }
            pts = simplified;
        }
        if let Some(cb) = clip_bounds {
            for p in &mut pts {
                p.x = p.x.clamp(cb.min_x(), cb.max_x());
                p.y = p.y.clamp(cb.min_y(), cb.max_y());
            }
        }
        if pts.len() >= 3 {
            contours.push(pts);
        }
    }
    if contours.is_empty() {
        None
    } else {
        Some(contours)
    }
}

/// Computes closed vector contours enclosing `tap_point` bounded by local barrier polylines & ellipses.
pub fn compute_fill_contours(
    tap_point: Point,
    region: Rect,
    gap_tolerance: f64,
    clip_bounds: Option<Rect>,
    polylines: &[BarrierPolyline<'_>],
    ellipses: &[BarrierEllipse],
) -> Option<Vec<Vec<Point>>> {
    if !is_finite_point(tap_point)
        || !gap_tolerance.is_finite()
        || !region.is_valid()
        || !region.max_x().is_finite()
        || !region.max_y().is_finite()
    {
        return None;
    }
    if let Some(cb) = clip_bounds {
        if !cb.is_valid() || !cb.contains_point(tap_point) {
            return None;
        }
    }
    if region.width <= 2.0 || region.height <= 2.0 {
        return None;
    }
    let max_dim = region.width.max(region.height);
    if !max_dim.is_finite() || max_dim <= 0.0 {
        return None;
    }
    let grid_scale = (2.0f64).min(MAX_GRID_DIMENSION / max_dim);
    if !(grid_scale > 0.0 && grid_scale.is_finite() && (1.0 / grid_scale).is_finite()) {
        return None;
    }
    let wf = (region.width * grid_scale).ceil();
    let hf = (region.height * grid_scale).ceil();
    if !(wf.is_finite() && hf.is_finite() && wf >= 4.0 && hf >= 4.0 && wf <= 4096.0 && hf <= 4096.0) {
        return None;
    }
    let w = wf as usize;
    let h = hf as usize;

    let mut barrier = vec![0u8; w * h];
    let extra_width = gap_tolerance.max(0.0) * 2.0;
    let flatten_tol = (0.4 / grid_scale).max(0.15);

    for item in polylines {
        let flat = flatten_barrier_polyline(item, flatten_tol);
        let raw_lw = if item.line_width.is_finite() {
            item.line_width.max(0.0)
        } else {
            0.0
        };
        let line_w = (raw_lw + extra_width).max(1.5 / grid_scale);
        let radius_px = (line_w * 0.5) * grid_scale;
        rasterize_polyline_pixels(&mut barrier, w, h, &flat, region, grid_scale, radius_px);
    }
    for ell in ellipses {
        rasterize_ellipse_pixels(&mut barrier, w, h, ell, region, grid_scale, extra_width);
    }

    let raw_seed_x = ((tap_point.x - region.x) * grid_scale).round() as isize;
    let raw_seed_y = ((tap_point.y - region.y) * grid_scale).round() as isize;
    let (seed_x, seed_y) = find_open_seed(raw_seed_x, raw_seed_y, &barrier, w, h)?;

    let mut filled = vec![0u8; w * h];
    let mut min_fx = seed_x;
    let mut max_fx = seed_x;
    let mut min_fy = seed_y;
    let mut max_fy = seed_y;

    let mut stack = Vec::with_capacity(1024);
    stack.push((seed_x, seed_y));

    #[inline]
    fn is_open(x: usize, y: usize, w: usize, filled: &[u8], barrier: &[u8]) -> bool {
        let idx = y * w + x;
        filled[idx] == 0 && barrier[idx] < 64
    }

    while let Some((sx, sy)) = stack.pop() {
        if !is_open(sx, sy, w, &filled, &barrier) {
            continue;
        }
        let mut lx = sx;
        while lx > 0 && is_open(lx - 1, sy, w, &filled, &barrier) {
            lx -= 1;
        }
        let mut rx = sx;
        while rx < w - 1 && is_open(rx + 1, sy, w, &filled, &barrier) {
            rx += 1;
        }

        // Bleed guard
        if lx == 0 || rx == w - 1 || sy == 0 || sy == h - 1 {
            return None;
        }

        let row = sy * w;
        for cell in &mut filled[(row + lx)..=(row + rx)] {
            *cell = 1;
        }
        min_fx = min_fx.min(lx);
        max_fx = max_fx.max(rx);
        min_fy = min_fy.min(sy);
        max_fy = max_fy.max(sy);

        for ny in [sy - 1, sy + 1] {
            let mut in_span = false;
            for x in lx..=rx {
                if is_open(x, ny, w, &filled, &barrier) {
                    if !in_span {
                        stack.push((x, ny));
                        in_span = true;
                    }
                } else {
                    in_span = false;
                }
            }
        }
    }

    let expand_radius = (((gap_tolerance + 1.0) * grid_scale).ceil() as usize).clamp(1, 24);
    let crop_min_x = min_fx.saturating_sub(expand_radius + 1);
    let crop_max_x = (max_fx + expand_radius + 1).min(w - 1);
    let crop_min_y = min_fy.saturating_sub(expand_radius + 1);
    let crop_max_y = (max_fy + expand_radius + 1).min(h - 1);
    let cw = crop_max_x - crop_min_x + 1;
    let ch = crop_max_y - crop_min_y + 1;
    if cw < 3 || ch < 3 {
        return None;
    }

    let pw = cw + 2;
    let ph = ch + 2;
    let mut mask = vec![0u8; pw * ph];
    for y in 0..ch {
        let src_row = (crop_min_y + y) * w + crop_min_x;
        let dst_row = (y + 1) * pw + 1;
        mask[dst_row..(dst_row + cw)].copy_from_slice(&filled[src_row..(src_row + cw)]);
    }

    if expand_radius > 0 {
        mask = dilate_separable(&mask, pw, ph, expand_radius);
    }

    let origin_x = region.x + (crop_min_x as isize - 1) as f64 / grid_scale;
    let origin_y = region.y + (crop_min_y as isize - 1) as f64 / grid_scale;
    vectorize_mask_contours(&mask, pw, ph, origin_x, origin_y, grid_scale, clip_bounds)
}

fn fill_polygon_even_odd(
    mask_buf: &mut [u8],
    w: usize,
    h: usize,
    contours: &[Vec<Point>],
    region: Rect,
    grid_scale: f64,
    fill_val: u8,
) {
    let mut crossings = Vec::with_capacity(64);
    for y in 0..h {
        crossings.clear();
        let scan_y = region.y + (y as f64 + 0.5) / grid_scale;
        for lp in contours {
            let n = lp.len();
            if n < 3 {
                continue;
            }
            let mut j = n - 1;
            for i in 0..n {
                let pi = lp[i];
                let pj = lp[j];
                if !is_finite_point(pi) || !is_finite_point(pj) {
                    j = i;
                    continue;
                }
                if (pi.y > scan_y) != (pj.y > scan_y) {
                    let dy = pj.y - pi.y;
                    if dy != 0.0 && dy.is_finite() {
                        let t = (scan_y - pi.y) / dy;
                        let ix = (1.0 - t) * pi.x + t * pj.x;
                        let gx = (ix - region.x) * grid_scale;
                        if gx.is_finite() {
                            crossings.push(gx);
                        }
                    }
                }
                j = i;
            }
        }
        if crossings.len() < 2 {
            continue;
        }
        crossings.sort_by(|a, b| a.total_cmp(b));
        let row = y * w;
        for pair in crossings.chunks_exact(2) {
            let x0 = (pair[0] - 0.5).ceil().max(0.0) as isize;
            let x1 = (pair[1] - 0.5).floor().min((w - 1) as f64) as isize;
            if x1 >= x0 {
                let ux0 = x0 as usize;
                let ux1 = x1 as usize;
                for cell in &mut mask_buf[(row + ux0)..=(row + ux1)] {
                    *cell = fill_val;
                }
            }
        }
    }
}

fn contour_bbox(contours: &[Vec<Point>]) -> Option<Rect> {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut found = false;
    for lp in contours {
        for &p in lp {
            if !is_finite_point(p) {
                continue;
            }
            if p.x < min_x { min_x = p.x; }
            if p.x > max_x { max_x = p.x; }
            if p.y < min_y { min_y = p.y; }
            if p.y > max_y { max_y = p.y; }
            found = true;
        }
    }
    if found {
        let w = max_x - min_x;
        let h = max_y - min_y;
        if w.is_finite() && h.is_finite() {
            Some(Rect::new(min_x, min_y, w, h))
        } else {
            None
        }
    } else {
        None
    }
}

/// Subtracts `cut_contours` from `existing_contours` (`existing \ cut`).
/// Returns `Ok(existing)` if boxes don't overlap, `Ok(new_contours)` if partial overlap, or `None` if fully covered.
pub enum SubtractFillResult {
    Unchanged,
    Empty,
    Contours(Vec<Vec<Point>>),
}

pub fn subtract_fill_contours(
    existing_contours: &[Vec<Point>],
    cut_contours: &[Vec<Point>],
) -> SubtractFillResult {
    let Some(old_box) = contour_bbox(existing_contours) else {
        return SubtractFillResult::Empty;
    };
    let Some(cut_box) = contour_bbox(cut_contours) else {
        return SubtractFillResult::Unchanged;
    };
    if !old_box.intersects(&cut_box) {
        return SubtractFillResult::Unchanged;
    }
    let region = old_box.inset(-4.0, -4.0);
    if !region.is_valid() || !region.max_x().is_finite() || !region.max_y().is_finite() {
        return SubtractFillResult::Empty;
    }
    let max_dim = region.width.max(region.height);
    if !max_dim.is_finite() || max_dim <= 0.5 {
        return SubtractFillResult::Empty;
    }

    let grid_scale = (2.0f64).min(640.0 / max_dim);
    if !(grid_scale > 0.0 && grid_scale.is_finite() && (1.0 / grid_scale).is_finite()) {
        return SubtractFillResult::Empty;
    }
    let wf = (region.width * grid_scale).ceil();
    let hf = (region.height * grid_scale).ceil();
    if !(wf.is_finite() && hf.is_finite() && wf > 0.0 && hf > 0.0 && wf <= 4096.0 && hf <= 4096.0) {
        return SubtractFillResult::Empty;
    }
    let w = (wf as usize).max(4);
    let h = (hf as usize).max(4);

    let mut buf = vec![0u8; w * h];
    fill_polygon_even_odd(&mut buf, w, h, existing_contours, region, grid_scale, 1);
    fill_polygon_even_odd(&mut buf, w, h, cut_contours, region, grid_scale, 0);

    let pw = w + 2;
    let ph = h + 2;
    let mut mask = vec![0u8; pw * ph];
    let mut remaining = 0usize;
    for y in 0..h {
        let src_row = y * w;
        let dst_row = (y + 1) * pw + 1;
        for x in 0..w {
            if buf[src_row + x] != 0 {
                mask[dst_row + x] = 1;
                remaining += 1;
            }
        }
    }
    if remaining < 4 {
        return SubtractFillResult::Empty;
    }

    let inv_scale = 1.0 / grid_scale;
    let origin_x = region.x - inv_scale;
    let origin_y = region.y - inv_scale;
    match vectorize_mask_contours(&mask, pw, ph, origin_x, origin_y, grid_scale, None) {
        Some(c) => SubtractFillResult::Contours(c),
        None => SubtractFillResult::Empty,
    }
}
