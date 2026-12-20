use std::collections::HashMap;
use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    #[inline]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    #[inline]
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self { x, y, width, height }
    }

    #[inline]
    pub fn min_x(&self) -> f64 {
        self.x
    }

    #[inline]
    pub fn max_x(&self) -> f64 {
        self.x + self.width
    }

    #[inline]
    pub fn min_y(&self) -> f64 {
        self.y
    }

    #[inline]
    pub fn max_y(&self) -> f64 {
        self.y + self.height
    }

    #[inline]
    pub fn is_valid(&self) -> bool {
        self.width > 0.0
            && self.height > 0.0
            && self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
    }

    #[inline]
    pub fn intersects(&self, other: &Rect) -> bool {
        !(self.max_x() < other.x
            || other.max_x() < self.x
            || self.max_y() < other.y
            || other.max_y() < self.y)
    }

    #[inline]
    pub fn contains_point(&self, p: Point) -> bool {
        p.x >= self.x && p.x <= self.max_x() && p.y >= self.y && p.y <= self.max_y()
    }

    #[inline]
    pub fn inset(&self, dx: f64, dy: f64) -> Rect {
        Rect {
            x: self.x + dx,
            y: self.y + dy,
            width: (self.width - dx * 2.0).max(0.0),
            height: (self.height - dy * 2.0).max(0.0),
        }
    }
}

#[inline]
pub fn distance(a: Point, b: Point) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

#[inline]
pub fn distance_squared(a: Point, b: Point) -> f64 {
    let dx = a.x - b.x;
    let dy = a.y - b.y;
    dx * dx + dy * dy
}

#[inline]
pub fn point_segment_distance_squared(p: Point, a: Point, b: Point) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len_sq = dx * dx + dy * dy;
    if len_sq <= 0.0 {
        let px = p.x - a.x;
        let py = p.y - a.y;
        return px * px + py * py;
    }
    let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / len_sq).clamp(0.0, 1.0);
    let proj_x = a.x + t * dx;
    let proj_y = a.y + t * dy;
    let rx = p.x - proj_x;
    let ry = p.y - proj_y;
    rx * rx + ry * ry
}

#[inline]
fn segments_intersect(a: Point, b: Point, c: Point, d: Point) -> bool {
    #[inline]
    fn cross(o: Point, u: Point, v: Point) -> f64 {
        (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x)
    }
    let d1 = cross(a, b, c);
    let d2 = cross(a, b, d);
    let d3 = cross(c, d, a);
    let d4 = cross(c, d, b);
    ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
}

#[inline]
pub fn segment_segment_distance_squared(a: Point, b: Point, c: Point, d: Point) -> f64 {
    if segments_intersect(a, b, c, d) {
        return 0.0;
    }
    point_segment_distance_squared(a, c, d)
        .min(point_segment_distance_squared(b, c, d))
        .min(point_segment_distance_squared(c, a, b))
        .min(point_segment_distance_squared(d, a, b))
}

#[inline]
pub fn point_in_polygon(point: Point, polygon: &[Point]) -> bool {
    let n = polygon.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let pi = polygon[i];
        let pj = polygon[j];
        if ((pi.y > point.y) != (pj.y > point.y))
            && (point.x < (pj.x - pi.x) * (point.y - pi.y) / (pj.y - pi.y) + pi.x)
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Ramer-Douglas-Peucker polyline simplification (matches Swift & TS implementations 1:1).
pub fn simplify_rdp(points: &[Point], tolerance: f64) -> Vec<Point> {
    if points.len() <= 2 || tolerance <= 0.0 {
        return points.to_vec();
    }
    let tol_sq = tolerance * tolerance;
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;

    let mut stack = Vec::with_capacity(64);
    stack.push((0usize, points.len() - 1));
    while let Some((start, end)) = stack.pop() {
        if end <= start + 1 {
            continue;
        }
        let a = points[start];
        let b = points[end];
        let mut max_dist_sq = 0.0;
        let mut max_idx = start;

        for (i, &p) in points.iter().enumerate().take(end).skip(start + 1) {
            let d_sq = point_segment_distance_squared(p, a, b);
            if d_sq > max_dist_sq {
                max_dist_sq = d_sq;
                max_idx = i;
            }
        }

        if max_dist_sq > tol_sq {
            keep[max_idx] = true;
            stack.push((start, max_idx));
            stack.push((max_idx, end));
        }
    }

    let mut out = Vec::with_capacity(points.len());
    for (i, &p) in points.iter().enumerate() {
        if keep[i] {
            out.push(p);
        }
    }
    out
}

/// Corner-preserving, spacing-aware 3-point pre-filter (endpoints pinned) followed by
/// centripetal Catmull-Rom (`alpha = 0.5`) to cubic Bézier control points
/// `[start, cp1, cp2, p2, cp1, cp2, p3, ...]` with sharp-corner chord tangents and handle clamping.
pub fn smooth_catmull_rom(points: &[Point]) -> Vec<Point> {
    let n = points.len();
    if n < 3 {
        return points.to_vec();
    }

    // 1. Light, corner-preserving, spacing-aware 3-point filter (endpoints pinned)
    let mut smoothed = Vec::with_capacity(n);
    smoothed.push(points[0]);

    let cos_sharp = (72.0 * PI / 180.0).cos();
    let cos_gentle = (25.0 * PI / 180.0).cos();

    for i in 1..(n - 1) {
        let prev = points[i - 1];
        let curr = points[i];
        let next = points[i + 1];
        let v1x = curr.x - prev.x;
        let v1y = curr.y - prev.y;
        let v2x = next.x - curr.x;
        let v2y = next.y - curr.y;
        let d1 = v1x.hypot(v1y);
        let d2 = v2x.hypot(v2y);

        if !(d1 >= 1e-4 && d2 >= 1e-4 && d1.is_finite() && d2.is_finite()) {
            smoothed.push(curr);
            continue;
        }
        let dist_ratio = d1.max(d2) / d1.min(d2);
        let ratio_factor = ((4.5 - dist_ratio) / 2.3).clamp(0.0, 1.0);

        let cos_theta = ((v1x * v2x + v1y * v2y) / (d1 * d2)).clamp(-1.0, 1.0);
        // Corner preservation: 0 smoothing at sharp bends (>=72°), smoothly ramping to 1 on curves (<=25°)
        let corner_factor = ((cos_theta - cos_sharp) / (cos_gentle - cos_sharp)).clamp(0.0, 1.0);
        // Spacing awareness: full smoothing up to 12pt, gently easing down to 0.35 on fast strokes
        let avg_dist = (d1 + d2) * 0.5;
        let spacing_factor = (1.0 - (avg_dist - 12.0) / 24.0).clamp(0.35, 1.0);
        let w = 0.25 * corner_factor * ratio_factor * spacing_factor;

        if !(w > 1e-4) {
            smoothed.push(curr);
        } else {
            let center_w = 1.0 - 2.0 * w;
            smoothed.push(Point::new(
                prev.x * w + curr.x * center_w + next.x * w,
                prev.y * w + curr.y * center_w + next.y * w,
            ));
        }
    }
    smoothed.push(points[n - 1]);

    // 2. Centripetal Catmull-Rom (alpha = 0.5) to cubic Bézier control points
    //    with 78° sharp-corner chord-tangent preservation and 0.38 * seg_len handle clamping.
    let corner_tangent_cos = (78.0 * PI / 180.0).cos();

    let is_sharp_vertex = |idx: usize, pts: &[Point]| -> bool {
        if idx == 0 || idx >= n - 1 {
            return false;
        }
        let a = pts[idx - 1];
        let b = pts[idx];
        let c = pts[idx + 1];
        let v1x = b.x - a.x;
        let v1y = b.y - a.y;
        let v2x = c.x - b.x;
        let v2y = c.y - b.y;
        let l1 = v1x.hypot(v1y);
        let l2 = v2x.hypot(v2y);
        if !(l1 >= 1e-4 && l2 >= 1e-4 && l1.is_finite() && l2.is_finite()) {
            return false;
        }
        (v1x * v2x + v1y * v2y) / (l1 * l2) < corner_tangent_cos
    };

    #[inline]
    fn clamp_handle(anchor: Point, handle: Point, max_len: f64) -> Point {
        let dx = handle.x - anchor.x;
        let dy = handle.y - anchor.y;
        let len = dx.hypot(dy);
        if len <= max_len || len < 1e-6 || !len.is_finite() {
            return handle;
        }
        let s = max_len / len;
        Point::new(anchor.x + dx * s, anchor.y + dy * s)
    }

    let mut result = Vec::with_capacity(1 + (n - 1) * 3);
    result.push(smoothed[0]);

    for i in 0..(n - 1) {
        let p1 = smoothed[i];
        let p2 = smoothed[i + 1];
        let seg_len = (p2.x - p1.x).hypot(p2.y - p1.y);
        let d12 = seg_len.sqrt().max(1e-4);
        let max_handle_len = seg_len * 0.38;

        let cp1 = if i == 0 || is_sharp_vertex(i, &smoothed) {
            Point::new(p1.x + (p2.x - p1.x) / 3.0, p1.y + (p2.y - p1.y) / 3.0)
        } else {
            let p0 = smoothed[i - 1];
            let d01 = (p1.x - p0.x).hypot(p1.y - p0.y).sqrt().max(1e-4);
            let denom = d01 + d12;
            let t1x = ((p1.x - p0.x) / d01) * (d12 / denom) + ((p2.x - p1.x) / d12) * (d01 / denom);
            let t1y = ((p1.y - p0.y) / d01) * (d12 / denom) + ((p2.y - p1.y) / d12) * (d01 / denom);
            clamp_handle(
                p1,
                Point::new(p1.x + (t1x * d12) / 3.0, p1.y + (t1y * d12) / 3.0),
                max_handle_len,
            )
        };

        let cp2 = if i + 2 >= n || is_sharp_vertex(i + 1, &smoothed) {
            Point::new(p2.x - (p2.x - p1.x) / 3.0, p2.y - (p2.y - p1.y) / 3.0)
        } else {
            let p3 = smoothed[i + 2];
            let d23 = (p3.x - p2.x).hypot(p3.y - p2.y).sqrt().max(1e-4);
            let denom = d12 + d23;
            let t2x = ((p2.x - p1.x) / d12) * (d23 / denom) + ((p3.x - p2.x) / d23) * (d12 / denom);
            let t2y = ((p2.y - p1.y) / d12) * (d23 / denom) + ((p3.y - p2.y) / d23) * (d12 / denom);
            clamp_handle(
                p2,
                Point::new(p2.x - (t2x * d12) / 3.0, p2.y - (t2y * d12) / 3.0),
                max_handle_len,
            )
        };

        result.push(cp1);
        result.push(cp2);
        result.push(p2);
    }

    result
}

/// Shrink-free corner-preserving Taubin polyline smoother with strictly pinned endpoints
/// and spacing/ratio guards so handwriting curves stay fluid while sharp corners and sparse
/// geometric shapes stay crisp.
///
/// Recalibrated slider scale (`amount` clamped to `[0.0, 1.0]`):
/// - `0.0` maps to previous `0.5` baseline (2 passes: `lambda = 0.24, mu = -0.16`).
/// - `0.5` maps to previous `1.0` level (2 passes: `lambda = 0.48, mu = -0.32`).
/// - `0.5..=1.0` adds up to 14 zero-overshoot shrink-free Taubin passes (`lambda = 0.45, mu = -0.45`).
pub fn smooth_stroke_points(points: &[Point], amount: f64) -> Vec<Point> {
    let n = points.len();
    if n < 4 || !amount.is_finite() {
        return points.to_vec();
    }
    let s = amount.clamp(0.0, 1.0);
    let base = (0.5 + s).min(1.0);

    let cos_sharp = (70.0 * PI / 180.0).cos();
    let cos_gentle = (20.0 * PI / 180.0).cos();

    let mut lock_weight = vec![0.0; n];
    for i in 1..(n - 1) {
        let prev = points[i - 1];
        let curr = points[i];
        let next = points[i + 1];
        let v1x = curr.x - prev.x;
        let v1y = curr.y - prev.y;
        let v2x = next.x - curr.x;
        let v2y = next.y - curr.y;
        let d1 = v1x.hypot(v1y);
        let d2 = v2x.hypot(v2y);
        if !(d1 >= 1e-4 && d2 >= 1e-4 && d1.is_finite() && d2.is_finite()) {
            continue;
        }
        let cos_theta = ((v1x * v2x + v1y * v2y) / (d1 * d2)).clamp(-1.0, 1.0);
        let corner_f = ((cos_theta - cos_sharp) / (cos_gentle - cos_sharp)).clamp(0.0, 1.0);
        let dist_ratio = d1.max(d2) / d1.min(d2);
        let ratio_f = ((4.0 - dist_ratio) / 2.0).clamp(0.0, 1.0);
        let avg_d = 0.5 * (d1 + d2);
        let sparse_f = ((44.0 - avg_d) / 16.0).clamp(0.0, 1.0);
        lock_weight[i] = corner_f * ratio_f * sparse_f;
    }

    let apply_taubin_pass = |cur: &mut Vec<Point>,
                             next_buf: &mut Vec<Point>,
                             lambda: f64,
                             mu: f64| {
        for &k in &[lambda, mu] {
            next_buf[0] = points[0];
            next_buf[n - 1] = points[n - 1];
            for i in 1..(n - 1) {
                let w = lock_weight[i] * k;
                if w.abs() <= 1e-6 {
                    next_buf[i] = cur[i];
                } else {
                    let mx = 0.5 * (cur[i - 1].x + cur[i + 1].x);
                    let my = 0.5 * (cur[i - 1].y + cur[i + 1].y);
                    next_buf[i] = Point::new(
                        cur[i].x + w * (mx - cur[i].x),
                        cur[i].y + w * (my - cur[i].y),
                    );
                }
            }
            std::mem::swap(cur, next_buf);
        }
    };

    let mut cur = points.to_vec();
    let mut next_buf = cur.clone();

    let base_lambda = 0.48 * base;
    let base_mu = -0.32 * base;
    for _ in 0..2 {
        apply_taubin_pass(&mut cur, &mut next_buf, base_lambda, base_mu);
    }

    if s > 0.5 {
        let extra = (s - 0.5) * 2.0;
        let total = extra * 14.0;
        let full = total.floor() as usize;
        let rem = total - full as f64;
        for _ in 0..full {
            apply_taubin_pass(&mut cur, &mut next_buf, 0.45, -0.45);
        }
        if rem > 1e-4 {
            apply_taubin_pass(&mut cur, &mut next_buf, 0.45 * rem, -0.45 * rem);
        }
    }

    cur
}

#[inline]
pub fn stroke_bounds(points: &[Point], line_width: f64, is_sharpie: bool) -> Option<Rect> {
    let first = *points.first()?;
    let mut min_x = first.x;
    let mut max_x = first.x;
    let mut min_y = first.y;
    let mut max_y = first.y;
    for &p in points.iter().skip(1) {
        if p.x < min_x {
            min_x = p.x;
        }
        if p.x > max_x {
            max_x = p.x;
        }
        if p.y < min_y {
            min_y = p.y;
        }
        if p.y > max_y {
            max_y = p.y;
        }
    }
    let margin = (if is_sharpie { line_width + 3.0 } else { line_width }) / 2.0 + 2.0;
    Some(Rect::new(
        min_x - margin,
        min_y - margin,
        (max_x - min_x) + margin * 2.0,
        (max_y - min_y) + margin * 2.0,
    ))
}

/// 2D uniform-grid spatial hash with reusable generation-stamped visit array.
pub struct SpatialHashGrid {
    cell_size: f64,
    buckets: HashMap<i64, Vec<usize>>,
    oversized_indices: Vec<usize>,
    bounds_by_index: Vec<Rect>,
    visit_stamp: Vec<u32>,
    visit_generation: u32,
}

impl SpatialHashGrid {
    pub fn new(cell_size: f64) -> Self {
        Self {
            cell_size: cell_size.max(32.0),
            buckets: HashMap::new(),
            oversized_indices: Vec::new(),
            bounds_by_index: Vec::new(),
            visit_stamp: Vec::new(),
            visit_generation: 0,
        }
    }

    #[inline]
    fn pack_cell(x: i32, y: i32) -> i64 {
        ((x as i64) << 32) | ((y as u32) as i64)
    }

    #[inline]
    fn clamp_i32(val: f64) -> i32 {
        val.floor().clamp(i32::MIN as f64, i32::MAX as f64) as i32
    }

    pub fn invalidate(&mut self) {
        self.buckets.clear();
        self.oversized_indices.clear();
        self.bounds_by_index.clear();
    }

    pub fn rebuild(&mut self, rects: &[Rect]) {
        self.buckets.clear();
        self.oversized_indices.clear();
        self.bounds_by_index.clear();
        self.bounds_by_index.reserve(rects.len());
        self.append_bounds(rects);
    }

    pub fn append_bounds(&mut self, rects: &[Rect]) {
        let base_idx = self.bounds_by_index.len();
        self.bounds_by_index.reserve(rects.len());
        for (i, &bounds) in rects.iter().enumerate() {
            let idx = base_idx + i;
            self.bounds_by_index.push(bounds);
            self.insert(idx, bounds);
        }
        if self.visit_stamp.len() < self.bounds_by_index.len() {
            self.visit_stamp.resize(self.bounds_by_index.len(), 0);
        }
    }

    pub fn append_from_flat(&mut self, flat_xywh: &[f64]) {
        let count = flat_xywh.len() / 4;
        let base_idx = self.bounds_by_index.len();
        self.bounds_by_index.reserve(count);
        for i in 0..count {
            let off = i * 4;
            let bounds = Rect::new(
                flat_xywh[off],
                flat_xywh[off + 1],
                flat_xywh[off + 2],
                flat_xywh[off + 3],
            );
            let idx = base_idx + i;
            self.bounds_by_index.push(bounds);
            self.insert(idx, bounds);
        }
        if self.visit_stamp.len() < self.bounds_by_index.len() {
            self.visit_stamp.resize(self.bounds_by_index.len(), 0);
        }
    }

    pub fn bounds_at(&self, index: usize) -> Option<Rect> {
        self.bounds_by_index
            .get(index)
            .copied()
            .filter(|r| r.is_valid())
    }

    pub fn count(&self) -> usize {
        self.bounds_by_index.len()
    }

    pub fn query_indices(&mut self, rect: Rect) -> Vec<usize> {
        if !rect.is_valid() || self.bounds_by_index.is_empty() {
            return Vec::new();
        }
        let min_cx = Self::clamp_i32(rect.min_x() / self.cell_size);
        let max_cx = Self::clamp_i32(rect.max_x() / self.cell_size);
        let min_cy = Self::clamp_i32(rect.min_y() / self.cell_size);
        let max_cy = Self::clamp_i32(rect.max_y() / self.cell_size);
        if min_cx > max_cx || min_cy > max_cy {
            return Vec::new();
        }

        let span_x = (max_cx as i64 - min_cx as i64) + 1;
        let span_y = (max_cy as i64 - min_cy as i64) + 1;
        if span_x > 64 || span_y > 64 || span_x * span_y > 2048 {
            let mut result = Vec::new();
            for (idx, b) in self.bounds_by_index.iter().enumerate() {
                if b.is_valid() && b.intersects(&rect) {
                    result.push(idx);
                }
            }
            return result;
        }

        if self.visit_stamp.len() < self.bounds_by_index.len() {
            self.visit_stamp.resize(self.bounds_by_index.len(), 0);
        }
        if self.visit_generation == u32::MAX {
            self.visit_stamp.fill(0);
            self.visit_generation = 1;
        } else {
            self.visit_generation += 1;
        }
        let gen = self.visit_generation;

        let mut result = Vec::new();
        for cx in min_cx..=max_cx {
            for cy in min_cy..=max_cy {
                if let Some(indices) = self.buckets.get(&Self::pack_cell(cx, cy)) {
                    for &idx in indices {
                        if idx < self.bounds_by_index.len() && self.visit_stamp[idx] != gen {
                            self.visit_stamp[idx] = gen;
                            let b = self.bounds_by_index[idx];
                            if b.is_valid() && b.intersects(&rect) {
                                result.push(idx);
                            }
                        }
                    }
                }
            }
        }
        for &idx in &self.oversized_indices {
            if idx < self.bounds_by_index.len() && self.visit_stamp[idx] != gen {
                self.visit_stamp[idx] = gen;
                let b = self.bounds_by_index[idx];
                if b.is_valid() && b.intersects(&rect) {
                    result.push(idx);
                }
            }
        }
        result.sort_unstable();
        result
    }

    fn insert(&mut self, index: usize, bounds: Rect) {
        if !bounds.is_valid() {
            return;
        }
        let min_cx = Self::clamp_i32(bounds.min_x() / self.cell_size);
        let max_cx = Self::clamp_i32(bounds.max_x() / self.cell_size);
        let min_cy = Self::clamp_i32(bounds.min_y() / self.cell_size);
        let max_cy = Self::clamp_i32(bounds.max_y() / self.cell_size);
        if min_cx > max_cx || min_cy > max_cy {
            return;
        }

        if (max_cx as i64 - min_cx as i64) > 64 || (max_cy as i64 - min_cy as i64) > 64 {
            self.oversized_indices.push(index);
            return;
        }
        for cx in min_cx..=max_cx {
            for cy in min_cy..=max_cy {
                self.buckets
                    .entry(Self::pack_cell(cx, cy))
                    .or_default()
                    .push(index);
            }
        }
    }
}

pub fn constrain_shape_end(start: Point, end: Point, is_line_like: bool) -> Point {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    if is_line_like {
        let len = dx.hypot(dy);
        if len <= 0.001 {
            return end;
        }
        let angle = dy.atan2(dx);
        let snapped = (angle / (PI / 4.0)).round() * (PI / 4.0);
        return Point::new(start.x + snapped.cos() * len, start.y + snapped.sin() * len);
    }
    let side = dx.abs().max(dy.abs());
    Point::new(
        start.x + if dx >= 0.0 { side } else { -side },
        start.y + if dy >= 0.0 { side } else { -side },
    )
}

pub fn resized_rect(start: Rect, corner: i32, dx: f64, dy: f64, min_size: f64) -> Option<Rect> {
    if start.width <= 0.0
        || start.height <= 0.0
        || !start.width.is_finite()
        || !start.height.is_finite()
        || !dx.is_finite()
        || !dy.is_finite()
    {
        return None;
    }
    let aspect = start.width / start.height;
    let drag_x = dx.abs() >= dy.abs();
    let max_x = start.x + start.width;
    let max_y = start.y + start.height;
    let new_rect = match corner {
        0 => {
            if drag_x {
                let new_w = min_size.max(start.width - dx);
                let new_h = new_w / aspect;
                Rect::new(max_x - new_w, max_y - new_h, new_w, new_h)
            } else {
                let new_h = min_size.max(start.height - dy);
                let new_w = new_h * aspect;
                Rect::new(max_x - new_w, max_y - new_h, new_w, new_h)
            }
        }
        1 => {
            if drag_x {
                let new_w = min_size.max(start.width + dx);
                let new_h = new_w / aspect;
                Rect::new(start.x, max_y - new_h, new_w, new_h)
            } else {
                let new_h = min_size.max(start.height - dy);
                let new_w = new_h * aspect;
                Rect::new(start.x, max_y - new_h, new_w, new_h)
            }
        }
        2 => {
            if drag_x {
                let new_w = min_size.max(start.width + dx);
                let new_h = new_w / aspect;
                Rect::new(start.x, start.y, new_w, new_h)
            } else {
                let new_h = min_size.max(start.height + dy);
                let new_w = new_h * aspect;
                Rect::new(start.x, start.y, new_w, new_h)
            }
        }
        3 => {
            if drag_x {
                let new_w = min_size.max(start.width - dx);
                let new_h = new_w / aspect;
                Rect::new(max_x - new_w, start.y, new_w, new_h)
            } else {
                let new_h = min_size.max(start.height + dy);
                let new_w = new_h * aspect;
                Rect::new(max_x - new_w, start.y, new_w, new_h)
            }
        }
        _ => return None,
    };
    if new_rect.width < min_size
        || new_rect.height < min_size
        || !new_rect.x.is_finite()
        || !new_rect.y.is_finite()
    {
        return None;
    }
    Some(new_rect)
}

pub fn resized_free_rect(
    start: Rect,
    corner: i32,
    dx: f64,
    dy: f64,
    min_size: f64,
    lock_aspect: bool,
) -> Option<Rect> {
    if lock_aspect {
        return resized_rect(start, corner, dx, dy, min_size);
    }
    if !start.width.is_finite() || !start.height.is_finite() || !dx.is_finite() || !dy.is_finite() {
        return None;
    }
    let mut min_x = start.x;
    let mut max_x = start.x + start.width;
    let mut min_y = start.y;
    let mut max_y = start.y + start.height;
    match corner {
        0 => {
            min_x = (max_x - min_size).min(start.x + dx);
            min_y = (max_y - min_size).min(start.y + dy);
        }
        1 => {
            max_x = (min_x + min_size).max(max_x + dx);
            min_y = (max_y - min_size).min(start.y + dy);
        }
        2 => {
            max_x = (min_x + min_size).max(max_x + dx);
            max_y = (min_y + min_size).max(max_y + dy);
        }
        3 => {
            min_x = (max_x - min_size).min(start.x + dx);
            max_y = (min_y + min_size).max(max_y + dy);
        }
        _ => return None,
    }
    Some(Rect::new(min_x, min_y, max_x - min_x, max_y - min_y))
}

pub fn normalize_angle(radians: f64) -> f64 {
    let mut a = radians % (2.0 * PI);
    if a <= -PI {
        a += 2.0 * PI;
    }
    if a > PI {
        a -= 2.0 * PI;
    }
    if a.abs() < 1e-6 {
        return 0.0;
    }
    a
}

pub fn rotate_point(point: Point, pivot: Point, radians: f64) -> Point {
    if radians == 0.0 {
        return point;
    }
    let dx = point.x - pivot.x;
    let dy = point.y - pivot.y;
    let cos_a = radians.cos();
    let sin_a = radians.sin();
    Point::new(
        pivot.x + dx * cos_a - dy * sin_a,
        pivot.y + dx * sin_a + dy * cos_a,
    )
}

pub fn snap_rotation_angle(
    radians: f64,
    snap_to_step: bool,
    step_radians: f64,
    cardinal_threshold: f64,
) -> (f64, bool) {
    let normalized = normalize_angle(radians);
    if snap_to_step && step_radians > 0.0 {
        let stepped = (normalized / step_radians).round() * step_radians;
        return (normalize_angle(stepped), true);
    }
    let cardinals = [-PI, -PI / 2.0, 0.0, PI / 2.0, PI];
    for c in cardinals {
        if (normalized - c).abs() <= cardinal_threshold {
            return (normalize_angle(c), true);
        }
    }
    (normalized, false)
}

/// Recognizes hand-drawn line, circle/ellipse, or axis-aligned rectangle from raw stroke points.
pub fn recognize_shape(points: &[Point]) -> Option<Vec<Point>> {
    if points.len() < 6 {
        return None;
    }
    let first = points[0];
    let last = *points.last()?;

    let mut min_x = first.x;
    let mut max_x = first.x;
    let mut min_y = first.y;
    let mut max_y = first.y;
    let mut total_length = 0.0;

    for i in 1..points.len() {
        let p = points[i];
        if p.x < min_x {
            min_x = p.x;
        }
        if p.x > max_x {
            max_x = p.x;
        }
        if p.y < min_y {
            min_y = p.y;
        }
        if p.y > max_y {
            max_y = p.y;
        }
        total_length += (p.x - points[i - 1].x).hypot(p.y - points[i - 1].y);
    }

    let width = max_x - min_x;
    let height = max_y - min_y;
    let diag = width.hypot(height);
    if diag < 28.0 || total_length < 28.0 {
        return None;
    }

    let end_dist = (last.x - first.x).hypot(last.y - first.y);

    // 1. Straight line check
    if end_dist >= 28.0 && total_length <= end_dist * 1.18 {
        let ldx = last.x - first.x;
        let ldy = last.y - first.y;
        let len_sq = (ldx * ldx + ldy * ldy).max(1e-6);
        let mut max_dev = 0.0;
        for &p in points {
            let t = (((p.x - first.x) * ldx + (p.y - first.y) * ldy) / len_sq).clamp(0.0, 1.0);
            let proj_x = first.x + t * ldx;
            let proj_y = first.y + t * ldy;
            let d = (p.x - proj_x).hypot(p.y - proj_y);
            if d > max_dev {
                max_dev = d;
            }
        }
        if max_dev / end_dist < 0.085 {
            let steps = 16;
            return Some(
                (0..=steps)
                    .map(|i| {
                        let t = i as f64 / steps as f64;
                        Point::new(first.x + (last.x - first.x) * t, first.y + (last.y - first.y) * t)
                    })
                    .collect(),
            );
        }
    }

    // Closed shape threshold
    let is_closed = end_dist <= (36.0f64).max(diag * 0.28);
    if !is_closed || width < 18.0 || height < 18.0 {
        return None;
    }

    // 2. Circle / Ellipse check
    let cx = (min_x + max_x) / 2.0;
    let cy = (min_y + max_y) / 2.0;
    let rx = width / 2.0;
    let ry = height / 2.0;
    let mut radial_err_sum = 0.0;
    for &p in points {
        let nx = (p.x - cx) / rx;
        let ny = (p.y - cy) / ry;
        radial_err_sum += (nx.hypot(ny) - 1.0).abs();
    }
    if (radial_err_sum / (points.len() as f64)) < 0.14 {
        let aspect = rx / ry;
        let (final_rx, final_ry) = if aspect > 0.85 && aspect < 1.18 {
            ((rx + ry) / 2.0, (rx + ry) / 2.0)
        } else {
            (rx, ry)
        };
        let segments = 64;
        return Some(
            (0..=segments)
                .map(|i| {
                    let angle = (i as f64 / segments as f64) * PI * 2.0;
                    Point::new(cx + angle.cos() * final_rx, cy + angle.sin() * final_ry)
                })
                .collect(),
        );
    }

    // 3. Axis-aligned Rectangle check
    let mut edge_err_sum = 0.0;
    for &p in points {
        let d_min = (p.x - min_x)
            .abs()
            .min((p.x - max_x).abs())
            .min((p.y - min_y).abs().min((p.y - max_y).abs()));
        edge_err_sum += d_min;
    }
    let perimeter = 2.0 * (width + height);
    if (edge_err_sum / points.len() as f64) / diag < 0.085
        && total_length >= perimeter * 0.78
        && total_length <= perimeter * 1.35
    {
        let corners = [
            Point::new(min_x, min_y),
            Point::new(max_x, min_y),
            Point::new(max_x, max_y),
            Point::new(min_x, max_y),
            Point::new(min_x, min_y),
        ];
        let steps_per_edge = 8;
        let mut dense = Vec::with_capacity(4 * steps_per_edge + 1);
        for e in 0..4 {
            let a = corners[e];
            let b = corners[e + 1];
            for s in 0..steps_per_edge {
                let t = s as f64 / steps_per_edge as f64;
                dense.push(Point::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
            }
        }
        dense.push(corners[0]);
        return Some(dense);
    }

    None
}

// MARK: - Erase Strokes & Fills (Zero-Copy Action Stream)

#[derive(Debug, Clone, Copy)]
pub struct StrokeDescriptor<'a> {
    pub points: &'a [Point],
    pub line_width: f64,
    pub is_eraser: bool,
    pub is_sharpie: bool,
    pub is_highlighter: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EraseMode {
    Partial = 0,
    Full = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EraseTarget {
    All = 0,
    Pen = 1,
    Sharpie = 2,
    Highlighter = 3,
    Fill = 4,
}

struct EraserSegment {
    a: Point,
    b: Point,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
}

/// Packed flat output for `erase_strokes`:
/// Sequence of operations:
/// - `[orig_idx as f64, 0.0]` -> keep original `strokes[orig_idx]` untouched
/// - `[orig_idx as f64, 1.0, pt_count as f64, x0, y0, ...]` -> new split stroke segment from `orig_idx`
pub fn erase_strokes_ops(
    strokes: &[StrokeDescriptor<'_>],
    eraser_points: &[Point],
    eraser_line_width: f64,
    mode: EraseMode,
    target: EraseTarget,
    grid: Option<&mut SpatialHashGrid>,
) -> Vec<f64> {
    if eraser_points.is_empty() || target == EraseTarget::Fill {
        let mut ops = Vec::with_capacity(strokes.len() * 2);
        for i in 0..strokes.len() {
            ops.push(i as f64);
            ops.push(0.0);
        }
        return ops;
    }

    let radius = (eraser_line_width / 2.0).max(0.5);
    let radius_sq = radius * radius;
    let Some(eb) = stroke_bounds(eraser_points, eraser_line_width, false) else {
        let mut ops = Vec::with_capacity(strokes.len() * 2);
        for i in 0..strokes.len() {
            ops.push(i as f64);
            ops.push(0.0);
        }
        return ops;
    };
    let eraser_bounds = eb.inset(-radius, -radius);

    let candidate_mask: Option<Vec<bool>> = grid.map(|g| {
        let idxs = g.query_indices(eraser_bounds);
        let mut mask = vec![false; strokes.len()];
        for idx in idxs {
            if idx < mask.len() {
                mask[idx] = true;
            }
        }
        mask
    });

    let is_targeted = |s: &StrokeDescriptor<'_>| -> bool {
        match target {
            EraseTarget::All => true,
            EraseTarget::Pen => !s.is_sharpie && !s.is_highlighter,
            EraseTarget::Sharpie => s.is_sharpie,
            EraseTarget::Highlighter => s.is_highlighter,
            EraseTarget::Fill => false,
        }
    };

    let simplified_owned: Vec<Point>;
    let eraser_pts: &[Point] = if eraser_points.len() > 16 {
        simplified_owned = simplify_rdp(eraser_points, (0.25f64).min(radius * 0.05));
        &simplified_owned
    } else {
        eraser_points
    };

    let eraser_segments: Vec<EraserSegment> = if eraser_pts.len() >= 2 {
        eraser_pts
            .windows(2)
            .map(|w| {
                let a = w[0];
                let b = w[1];
                EraserSegment {
                    a,
                    b,
                    min_x: a.x.min(b.x) - radius,
                    max_x: a.x.max(b.x) + radius,
                    min_y: a.y.min(b.y) - radius,
                    max_y: a.y.max(b.y) + radius,
                }
            })
            .collect()
    } else {
        let p = eraser_pts[0];
        vec![EraserSegment {
            a: p,
            b: p,
            min_x: p.x - radius,
            max_x: p.x + radius,
            min_y: p.y - radius,
            max_y: p.y + radius,
        }]
    };

    let eb_min_x = eraser_bounds.min_x();
    let eb_max_x = eraser_bounds.max_x();
    let eb_min_y = eraser_bounds.min_y();
    let eb_max_y = eraser_bounds.max_y();

    let point_hit = |p: Point| -> bool {
        if p.x < eb_min_x || p.x > eb_max_x || p.y < eb_min_y || p.y > eb_max_y {
            return false;
        }
        for seg in &eraser_segments {
            if p.x < seg.min_x || p.x > seg.max_x || p.y < seg.min_y || p.y > seg.max_y {
                continue;
            }
            if point_segment_distance_squared(p, seg.a, seg.b) < radius_sq {
                return true;
            }
        }
        false
    };

    let edge_hit = |pa: Point, pb: Point| -> bool {
        let s_min_x = pa.x.min(pb.x);
        let s_max_x = pa.x.max(pb.x);
        if s_max_x < eb_min_x || s_min_x > eb_max_x {
            return false;
        }
        let s_min_y = pa.y.min(pb.y);
        let s_max_y = pa.y.max(pb.y);
        if s_max_y < eb_min_y || s_min_y > eb_max_y {
            return false;
        }
        for seg in &eraser_segments {
            if s_max_x < seg.min_x || s_min_x > seg.max_x || s_max_y < seg.min_y || s_min_y > seg.max_y {
                continue;
            }
            if segment_segment_distance_squared(pa, pb, seg.a, seg.b) < radius_sq {
                return true;
            }
        }
        false
    };

    let mut ops = Vec::with_capacity(strokes.len() * 2);

    if mode == EraseMode::Full {
        for (idx, pen) in strokes.iter().enumerate() {
            if let Some(mask) = &candidate_mask {
                if !mask[idx] {
                    ops.push(idx as f64);
                    ops.push(0.0);
                    continue;
                }
            }
            let sb = stroke_bounds(pen.points, pen.line_width, pen.is_sharpie);
            let hit = if pen.is_eraser
                || !is_targeted(pen)
                || sb.map_or(true, |b| !b.intersects(&eraser_bounds))
            {
                false
            } else if pen.points.len() == 1 {
                point_hit(pen.points[0])
            } else {
                pen.points.windows(2).any(|w| edge_hit(w[0], w[1]))
            };
            if !hit {
                ops.push(idx as f64);
                ops.push(0.0);
            }
        }
        return ops;
    }

    // Partial mode
    for (idx, pen) in strokes.iter().enumerate() {
        if let Some(mask) = &candidate_mask {
            if !mask[idx] {
                ops.push(idx as f64);
                ops.push(0.0);
                continue;
            }
        }
        let sb = stroke_bounds(pen.points, pen.line_width, pen.is_sharpie);
        if pen.is_eraser || !is_targeted(pen) || sb.map_or(true, |b| !b.intersects(&eraser_bounds)) {
            ops.push(idx as f64);
            ops.push(0.0);
            continue;
        }

        let mut segment: Vec<Point> = Vec::new();
        let mut produced: Vec<Vec<Point>> = Vec::new();
        let mut any_erased = false;
        for i in 0..pen.points.len() {
            let pp = pen.points[i];
            let erased_point = point_hit(pp);
            let erased_edge =
                i > 0 && !erased_point && !segment.is_empty() && edge_hit(pen.points[i - 1], pp);
            if erased_point || erased_edge {
                any_erased = true;
                if segment.len() >= 2 {
                    produced.push(std::mem::take(&mut segment));
                } else {
                    segment.clear();
                }
                if !erased_point {
                    segment.push(pp);
                }
            } else {
                segment.push(pp);
            }
        }

        if !any_erased {
            ops.push(idx as f64);
            ops.push(0.0);
            continue;
        }
        if segment.len() >= 2 {
            produced.push(segment);
        }
        for piece in produced {
            ops.push(idx as f64);
            ops.push(1.0);
            ops.push(piece.len() as f64);
            for pt in piece {
                ops.push(pt.x);
                ops.push(pt.y);
            }
        }
    }
    ops
}

pub fn erase_fills_kept_indices(
    fills: &[Vec<Vec<Point>>],
    eraser_points: &[Point],
    eraser_line_width: f64,
    target: EraseTarget,
) -> Vec<usize> {
    if eraser_points.is_empty() || (target != EraseTarget::All && target != EraseTarget::Fill) {
        return (0..fills.len()).collect();
    }
    let radius = (eraser_line_width / 2.0).max(0.5);
    let radius_sq = radius * radius;
    let Some(eb) = stroke_bounds(eraser_points, eraser_line_width, false) else {
        return (0..fills.len()).collect();
    };
    let eraser_bounds = eb.inset(-radius, -radius);

    let mut kept = Vec::with_capacity(fills.len());
    'fill_loop: for (fill_idx, contours) in fills.iter().enumerate() {
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut found = false;
        for lp in contours {
            for &p in lp {
                if p.x < min_x { min_x = p.x; }
                if p.x > max_x { max_x = p.x; }
                if p.y < min_y { min_y = p.y; }
                if p.y > max_y { max_y = p.y; }
                found = true;
            }
        }
        if !found {
            kept.push(fill_idx);
            continue;
        }
        let fb = Rect::new(min_x, min_y, max_x - min_x, max_y - min_y);
        if !fb.intersects(&eraser_bounds) {
            kept.push(fill_idx);
            continue;
        }
        let f_min_x = fb.x - radius;
        let f_max_x = fb.max_x() + radius;
        let f_min_y = fb.y - radius;
        let f_max_y = fb.max_y() + radius;

        for &ep in eraser_points {
            if ep.x < f_min_x || ep.x > f_max_x || ep.y < f_min_y || ep.y > f_max_y {
                continue;
            }
            if fb.contains_point(ep) {
                let mut inside = false;
                for lp in contours {
                    if lp.len() >= 3 && point_in_polygon(ep, lp) {
                        inside = !inside;
                    }
                }
                if inside {
                    continue 'fill_loop;
                }
            }
            for lp in contours {
                let n = lp.len();
                for i in 0..n {
                    let a = lp[i];
                    let b = lp[(i + 1) % n];
                    if point_segment_distance_squared(ep, a, b) < radius_sq {
                        continue 'fill_loop;
                    }
                }
            }
        }
        if eraser_points.len() >= 2 {
            for w in eraser_points.windows(2) {
                let ea = w[0];
                let eb = w[1];
                if ea.x.max(eb.x) < f_min_x
                    || ea.x.min(eb.x) > f_max_x
                    || ea.y.max(eb.y) < f_min_y
                    || ea.y.min(eb.y) > f_max_y
                {
                    continue;
                }
                for lp in contours {
                    let n = lp.len();
                    for i in 0..n {
                        let a = lp[i];
                        let b = lp[(i + 1) % n];
                        if segment_segment_distance_squared(ea, eb, a, b) < radius_sq {
                            continue 'fill_loop;
                        }
                    }
                }
            }
        }
        kept.push(fill_idx);
    }
    kept
}
