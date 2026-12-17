/* tslint:disable */
/* eslint-disable */
export function wasm_simplify_rdp(flat_pts: Float64Array, epsilon: number): Float64Array;
export function wasm_decode_wb(data: Uint8Array): WasmDecodedWb;
export function wasm_smooth_catmull_rom(flat_pts: Float64Array): Float64Array;
/**
 * Returns `[x, y, width, height]` or empty Vec if stroke has no points.
 */
export function wasm_stroke_bounds(flat_pts: Float64Array, line_width: number, is_sharpie: boolean): Float64Array;
export function wasm_point_in_polygon(px: number, py: number, poly_flat: Float64Array): boolean;
export function wasm_recognize_shape(flat_pts: Float64Array): Float64Array;
export function wasm_erase_strokes_ops(strokes_flat_pts: Float64Array, stroke_pt_counts: Uint32Array, stroke_widths: Float64Array, stroke_flags: Uint8Array, eraser_flat_pts: Float64Array, eraser_line_width: number, mode: number, target: number): Float64Array;
export function wasm_erase_strokes_ops_with_grid(strokes_flat_pts: Float64Array, stroke_pt_counts: Uint32Array, stroke_widths: Float64Array, stroke_flags: Uint8Array, eraser_flat_pts: Float64Array, eraser_line_width: number, mode: number, target: number, grid: WasmSpatialHashGrid): Float64Array;
export function wasm_erase_fills_kept_indices(fills_flat_pts: Float64Array, contour_pt_counts: Uint32Array, fill_contour_counts: Uint32Array, eraser_flat_pts: Float64Array, eraser_line_width: number, target: number): Uint32Array;
/**
 * Returns `[contourCount, ptCount0, x0, y0, ...]` or empty Vec if no closed region found.
 */
export function wasm_compute_fill_contours(tap_x: number, tap_y: number, reg_x: number, reg_y: number, reg_w: number, reg_h: number, gap_tolerance: number, clip_xywh: Float64Array, poly_flat_pts: Float64Array, poly_counts: Uint32Array, poly_widths: Float64Array, poly_modes: Uint8Array, ellipses_flat: Float64Array): Float64Array;
/**
 * First element is status: `0.0 = unchanged`, `1.0 = empty`, `2.0 = replaced` followed by `[contourCount, ptCount0, x0, y0, ...]`.
 */
export function wasm_subtract_fill_contours(existing_flat_pts: Float64Array, existing_counts: Uint32Array, cut_flat_pts: Float64Array, cut_counts: Uint32Array): Float64Array;
export function wasm_is_binary_wb(bytes: Uint8Array): boolean;
export function wasm_encode_wb(meta_json: string, floats: Float64Array, packed_blobs: Uint8Array, blob_lens: Uint32Array): Uint8Array;
export function wasm_point_segment_distance_squared(px: number, py: number, ax: number, ay: number, bx: number, by: number): number;
export function wasm_segment_segment_distance_squared(p1x: number, p1y: number, q1x: number, q1y: number, p2x: number, p2y: number, q2x: number, q2y: number): number;
export function wasm_constrain_shape_end(start_x: number, start_y: number, end_x: number, end_y: number, is_line_like: boolean): Float64Array;
export function wasm_resized_rect(x: number, y: number, width: number, height: number, corner: number, dx: number, dy: number, min_size: number): Float64Array;
export function wasm_resized_free_rect(x: number, y: number, width: number, height: number, corner: number, dx: number, dy: number, min_size: number, lock_aspect: boolean): Float64Array;
export function wasm_normalize_angle(radians: number): number;
export function wasm_rotate_point(px: number, py: number, pivot_x: number, pivot_y: number, radians: number): Float64Array;
/**
 * Returns `[angle, snapped ? 1.0 : 0.0]`.
 */
export function wasm_snap_rotation_angle(radians: number, snap_to_step: boolean, step_radians: number, cardinal_threshold: number): Float64Array;
export class WasmDecodedWb {
  private constructor();
  free(): void;
  readonly blob_offsets: Uint32Array;
  readonly floats: Float64Array;
  readonly blob_lens: Uint32Array;
  readonly meta_json: string;
}
export class WasmSpatialHashGrid {
  free(): void;
  invalidate(): void;
  append_flat(flat_xywh: Float64Array): void;
  rebuild_flat(flat_xywh: Float64Array): void;
  query_indices(x: number, y: number, width: number, height: number): Uint32Array;
  constructor(cell_size: number);
  count(): number;
  bounds_at(index: number): Float64Array;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_wasmdecodedwb_free: (a: number, b: number) => void;
  readonly __wbg_wasmspatialhashgrid_free: (a: number, b: number) => void;
  readonly tc_compute_fill_contours: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => void;
  readonly tc_constrain_shape_end: (a: number, b: number, c: number, d: number) => void;
  readonly tc_decode_wb: (a: number, b: number, c: number) => void;
  readonly tc_encode_wb: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
  readonly tc_erase_fills_kept_indices: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
  readonly tc_erase_strokes_ops: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
  readonly tc_free_byte_buffer: (a: number) => void;
  readonly tc_free_contour_buffer: (a: number) => void;
  readonly tc_free_f64_buffer: (a: number) => void;
  readonly tc_free_point_buffer: (a: number) => void;
  readonly tc_free_u32_buffer: (a: number) => void;
  readonly tc_free_wb_decode_result: (a: number) => void;
  readonly tc_is_binary_wb: (a: number, b: number) => number;
  readonly tc_point_in_polygon: (a: number, b: number, c: number) => number;
  readonly tc_point_segment_distance_squared: (a: number, b: number, c: number) => number;
  readonly tc_recognize_shape: (a: number, b: number, c: number) => void;
  readonly tc_resized_free_rect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
  readonly tc_resized_rect: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
  readonly tc_rotate_point: (a: number, b: number, c: number, d: number) => void;
  readonly tc_segment_segment_distance_squared: (a: number, b: number, c: number, d: number) => number;
  readonly tc_simplify_rdp: (a: number, b: number, c: number, d: number) => void;
  readonly tc_smooth_catmull_rom: (a: number, b: number, c: number) => void;
  readonly tc_snap_rotation_angle: (a: number, b: number, c: number, d: number, e: number) => number;
  readonly tc_spatial_grid_append: (a: number, b: number, c: number) => void;
  readonly tc_spatial_grid_bounds_at: (a: number, b: number, c: number) => number;
  readonly tc_spatial_grid_count: (a: number) => number;
  readonly tc_spatial_grid_free: (a: number) => void;
  readonly tc_spatial_grid_invalidate: (a: number) => void;
  readonly tc_spatial_grid_new: (a: number) => number;
  readonly tc_spatial_grid_query: (a: number, b: number, c: number) => void;
  readonly tc_spatial_grid_rebuild: (a: number, b: number, c: number) => void;
  readonly tc_stroke_bounds: (a: number, b: number, c: number, d: number, e: number) => number;
  readonly tc_subtract_fill_contours: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly wasm_compute_fill_contours: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number) => [number, number];
  readonly wasm_constrain_shape_end: (a: number, b: number, c: number, d: number, e: number) => [number, number];
  readonly wasm_decode_wb: (a: number, b: number) => [number, number, number];
  readonly wasm_encode_wb: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
  readonly wasm_erase_fills_kept_indices: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
  readonly wasm_erase_strokes_ops: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => [number, number];
  readonly wasm_erase_strokes_ops_with_grid: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => [number, number];
  readonly wasm_is_binary_wb: (a: number, b: number) => number;
  readonly wasm_normalize_angle: (a: number) => number;
  readonly wasm_point_in_polygon: (a: number, b: number, c: number, d: number) => number;
  readonly wasm_point_segment_distance_squared: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
  readonly wasm_recognize_shape: (a: number, b: number) => [number, number];
  readonly wasm_resized_free_rect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
  readonly wasm_resized_rect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
  readonly wasm_rotate_point: (a: number, b: number, c: number, d: number, e: number) => [number, number];
  readonly wasm_simplify_rdp: (a: number, b: number, c: number) => [number, number];
  readonly wasm_smooth_catmull_rom: (a: number, b: number) => [number, number];
  readonly wasm_snap_rotation_angle: (a: number, b: number, c: number, d: number) => [number, number];
  readonly wasm_stroke_bounds: (a: number, b: number, c: number, d: number) => [number, number];
  readonly wasm_subtract_fill_contours: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
  readonly wasmdecodedwb_blob_lens: (a: number) => [number, number];
  readonly wasmdecodedwb_blob_offsets: (a: number) => [number, number];
  readonly wasmdecodedwb_floats: (a: number) => [number, number];
  readonly wasmdecodedwb_meta_json: (a: number) => [number, number];
  readonly wasmspatialhashgrid_append_flat: (a: number, b: number, c: number) => void;
  readonly wasmspatialhashgrid_bounds_at: (a: number, b: number) => [number, number];
  readonly wasmspatialhashgrid_count: (a: number) => number;
  readonly wasmspatialhashgrid_invalidate: (a: number) => void;
  readonly wasmspatialhashgrid_new: (a: number) => number;
  readonly wasmspatialhashgrid_query_indices: (a: number, b: number, c: number, d: number, e: number) => [number, number];
  readonly wasmspatialhashgrid_rebuild_flat: (a: number, b: number, c: number) => void;
  readonly tc_normalize_angle: (a: number) => number;
  readonly wasm_segment_segment_distance_squared: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
  readonly __wbindgen_export_0: WebAssembly.Table;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __externref_table_dealloc: (a: number) => void;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
