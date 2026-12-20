#ifndef TISSUE_CORE_H
#define TISSUE_CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct TcPoint {
    double x;
    double y;
} TcPoint;

typedef struct TcRect {
    double x;
    double y;
    double width;
    double height;
} TcRect;

typedef struct TcBarrierEllipse {
    double cx;
    double cy;
    double rx;
    double ry;
    double rotation;
    double line_width;
} TcBarrierEllipse;

typedef struct TcPointBuffer {
    TcPoint *ptr;
    size_t len;
} TcPointBuffer;

typedef struct TcContourBuffer {
    TcPoint *points_ptr;
    size_t points_len;
    uint32_t *counts_ptr;
    size_t contour_count;
} TcContourBuffer;

typedef struct TcU32Buffer {
    uint32_t *ptr;
    size_t len;
} TcU32Buffer;

typedef struct TcF64Buffer {
    double *ptr;
    size_t len;
} TcF64Buffer;

typedef struct TcByteBuffer {
    uint8_t *ptr;
    size_t len;
} TcByteBuffer;

typedef struct TcWbDecodeResult {
    uint32_t error_code;
    TcByteBuffer meta_json;
    TcF64Buffer floats;
    size_t *blob_offsets;
    size_t *blob_lens;
    size_t blob_count;
} TcWbDecodeResult;

typedef struct TcSpatialHashGrid TcSpatialHashGrid;

// Memory deallocation
void tc_free_point_buffer(TcPointBuffer buf);
void tc_free_contour_buffer(TcContourBuffer buf);
void tc_free_u32_buffer(TcU32Buffer buf);
void tc_free_f64_buffer(TcF64Buffer buf);
void tc_free_byte_buffer(TcByteBuffer buf);
void tc_free_wb_decode_result(TcWbDecodeResult res);

// Geometry
TcPointBuffer tc_simplify_rdp(const TcPoint *pts_ptr, size_t pts_len, double epsilon);
TcPointBuffer tc_smooth_catmull_rom(const TcPoint *pts_ptr, size_t pts_len);
TcPointBuffer tc_smooth_stroke_points(const TcPoint *pts_ptr, size_t pts_len, double amount);
bool tc_stroke_bounds(const TcPoint *pts_ptr, size_t pts_len, double line_width, bool is_sharpie, TcRect *out_rect);
bool tc_point_in_polygon(TcPoint pt, const TcPoint *poly_ptr, size_t poly_len);
double tc_point_segment_distance_squared(TcPoint p, TcPoint a, TcPoint b);
double tc_segment_segment_distance_squared(TcPoint p1, TcPoint q1, TcPoint p2, TcPoint q2);
TcPoint tc_constrain_shape_end(TcPoint start, TcPoint end, bool is_line_like);
bool tc_resized_rect(TcRect start, int32_t corner, double dx, double dy, double min_size, TcRect *out_rect);
bool tc_resized_free_rect(TcRect start, int32_t corner, double dx, double dy, double min_size, bool lock_aspect, TcRect *out_rect);
double tc_normalize_angle(double radians);
TcPoint tc_rotate_point(TcPoint point, TcPoint pivot, double radians);
double tc_snap_rotation_angle(double radians, bool snap_to_step, double step_radians, double cardinal_threshold, bool *out_snapped);
TcPointBuffer tc_recognize_shape(const TcPoint *pts_ptr, size_t pts_len);

TcF64Buffer tc_erase_strokes_ops(
    const TcPoint *strokes_pts,
    size_t strokes_pts_len,
    const uint32_t *stroke_pt_counts,
    const double *stroke_widths,
    const uint8_t *stroke_flags,
    size_t stroke_count,
    const TcPoint *eraser_pts,
    size_t eraser_len,
    double eraser_line_width,
    uint8_t mode,
    uint8_t target,
    TcSpatialHashGrid *grid_or_null
);

TcU32Buffer tc_erase_fills_kept_indices(
    const TcPoint *fills_pts,
    size_t fills_pts_len,
    const uint32_t *contour_pt_counts,
    const uint32_t *fill_contour_counts,
    size_t fill_count,
    const TcPoint *eraser_pts,
    size_t eraser_len,
    double eraser_line_width,
    uint8_t target
);

// Spatial Hash Grid
TcSpatialHashGrid *tc_spatial_grid_new(double cell_size);
void tc_spatial_grid_free(TcSpatialHashGrid *grid);
void tc_spatial_grid_invalidate(TcSpatialHashGrid *grid);
void tc_spatial_grid_rebuild(TcSpatialHashGrid *grid, const TcRect *bounds_ptr, size_t count);
void tc_spatial_grid_append(TcSpatialHashGrid *grid, const TcRect *bounds_ptr, size_t count);
bool tc_spatial_grid_bounds_at(const TcSpatialHashGrid *grid, size_t index, TcRect *out_rect);
size_t tc_spatial_grid_count(const TcSpatialHashGrid *grid);
TcU32Buffer tc_spatial_grid_query(TcSpatialHashGrid *grid, TcRect rect);

// Flood Fill (poly_modes: 0=polyline, 1=closedPolygon, 2=catmullRomStroke, 3=quadSplineStroke, 4=cubicBezier)
TcContourBuffer tc_compute_fill_contours(
    TcPoint tap_point,
    TcRect region,
    double gap_tolerance,
    bool has_clip_bounds,
    TcRect clip_bounds,
    const TcPoint *poly_pts,
    size_t poly_pts_len,
    const uint32_t *poly_counts,
    const double *poly_widths,
    const uint8_t *poly_modes,
    size_t poly_count,
    const TcBarrierEllipse *ellipses,
    size_t ellipse_count
);

TcContourBuffer tc_subtract_fill_contours(
    const TcPoint *existing_pts,
    size_t existing_pts_len,
    const uint32_t *existing_counts,
    size_t existing_count,
    const TcPoint *cut_pts,
    size_t cut_pts_len,
    const uint32_t *cut_counts,
    size_t cut_count,
    uint8_t *out_status
);

// TBWB Binary Codec
bool tc_is_binary_wb(const uint8_t *ptr, size_t len);

uint32_t tc_encode_wb(
    const uint8_t *meta_json_ptr,
    size_t meta_json_len,
    const double *floats_ptr,
    size_t floats_len,
    const uint8_t *const *blob_ptrs,
    const size_t *blob_lens,
    size_t blob_count,
    TcByteBuffer *out_bytes
);

TcWbDecodeResult tc_decode_wb(const uint8_t *data_ptr, size_t data_len);

#ifdef __cplusplus
}
#endif

#endif /* TISSUE_CORE_H */
