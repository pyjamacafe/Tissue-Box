#[cfg(not(target_arch = "wasm32"))]
pub mod ffi_c;
#[cfg(target_arch = "wasm32")]
pub mod ffi_wasm;
pub mod flood_fill;
pub mod geometry;
pub mod wb_codec;

#[cfg(test)]
mod tests {
    use crate::flood_fill::{
        compute_fill_contours, subtract_fill_contours, BarrierCurveMode, BarrierEllipse,
        BarrierPolyline, SubtractFillResult,
    };
    use crate::geometry::{
        constrain_shape_end, erase_fills_kept_indices, erase_strokes_ops, normalize_angle,
        point_in_polygon, recognize_shape, resized_free_rect, resized_rect, simplify_rdp,
        smooth_catmull_rom, smooth_stroke_points, snap_rotation_angle, stroke_bounds, EraseMode,
        EraseTarget, Point, Rect, SpatialHashGrid, StrokeDescriptor,
    };
    use crate::wb_codec::{
        decode_wb, encode_wb, is_binary_wb, CodecError, WbDocument, WbFill, WbImage, WbMetaDoc,
        WbPdfDocument, WbScene, WbShape, WbShapeBinding, WbStroke, WbStrokeMeta, WbTextLabel,
        FLAG_GROUP_IDS, FLAG_Z_ORDER,
    };
    use std::f64::consts::PI;

    #[test]
    fn test_geometry_rdp_catmull_bounds_polygon() {
        let line = vec![
            Point::new(0.0, 0.0),
            Point::new(5.0, 0.05),
            Point::new(10.0, 0.0),
            Point::new(15.0, 10.0),
        ];
        let simp = simplify_rdp(&line, 0.5);
        assert_eq!(simp.len(), 3);
        assert_eq!(simp[0], Point::new(0.0, 0.0));
        assert_eq!(simp[1], Point::new(10.0, 0.0));
        assert_eq!(simp[2], Point::new(15.0, 10.0));

        let cat = smooth_catmull_rom(&simp);
        assert_eq!(cat.len(), 1 + (simp.len() - 1) * 3);

        let b = stroke_bounds(&line, 4.0, false).unwrap();
        assert!((b.x - (-4.0)).abs() < 1e-6);
        assert!((b.width - 23.0).abs() < 1e-6);

        let square = vec![
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 10.0),
            Point::new(0.0, 10.0),
        ];
        assert!(point_in_polygon(Point::new(5.0, 5.0), &square));
        assert!(!point_in_polygon(Point::new(15.0, 5.0), &square));
    }

    #[test]
    fn test_geometry_resize_rotate_constrain_recognize() {
        let r = Rect::new(10.0, 20.0, 100.0, 50.0);
        let scaled = resized_rect(r, 2, 20.0, 5.0, 8.0).unwrap();
        assert!((scaled.width - 120.0).abs() < 1e-6);
        assert!((scaled.height - 60.0).abs() < 1e-6);

        let free = resized_free_rect(r, 0, -10.0, -5.0, 8.0, false).unwrap();
        assert!((free.x - 0.0).abs() < 1e-6);
        assert!((free.width - 110.0).abs() < 1e-6);

        let snapped = constrain_shape_end(Point::new(0.0, 0.0), Point::new(100.0, 40.0), false);
        assert!((snapped.x - 100.0).abs() < 1e-6);
        assert!((snapped.y - 100.0).abs() < 1e-6);

        let (ang, did_snap) = snap_rotation_angle(PI / 2.0 + 0.02, false, 0.0, 0.08);
        assert!(did_snap);
        assert!((ang - PI / 2.0).abs() < 1e-6);
        assert!((normalize_angle(3.0 * PI) - PI).abs() < 1e-6);

        // Circle recognition
        let circle: Vec<Point> = (0..32)
            .map(|i| {
                let a = (i as f64 / 31.0) * 2.0 * PI;
                Point::new(200.0 + 50.0 * a.cos(), 200.0 + 50.0 * a.sin())
            })
            .collect();
        let rec = recognize_shape(&circle).expect("circle should be recognized");
        assert_eq!(rec.len(), 65);
    }

    #[test]
    fn test_spatial_grid_and_erase() {
        let mut grid = SpatialHashGrid::new(256.0);
        grid.rebuild(&[
            Rect::new(0.0, 0.0, 50.0, 50.0),
            Rect::new(1000.0, 1000.0, 40.0, 40.0),
        ]);
        assert_eq!(grid.count(), 2);
        let q = grid.query_indices(Rect::new(10.0, 10.0, 20.0, 20.0));
        assert_eq!(q, vec![0]);

        let s0: Vec<Point> = (0..10).map(|i| Point::new(i as f64 * 10.0, 20.0)).collect();
        let s1 = vec![Point::new(1000.0, 1000.0), Point::new(1020.0, 1020.0)];
        let descriptors = [
            StrokeDescriptor {
                points: &s0,
                line_width: 4.0,
                is_eraser: false,
                is_sharpie: false,
                is_highlighter: false,
            },
            StrokeDescriptor {
                points: &s1,
                line_width: 4.0,
                is_eraser: false,
                is_sharpie: false,
                is_highlighter: false,
            },
        ];
        let eraser = vec![Point::new(45.0, 10.0), Point::new(45.0, 30.0)];
        let ops = erase_strokes_ops(
            &descriptors,
            &eraser,
            10.0,
            EraseMode::Partial,
            EraseTarget::Pen,
            Some(&mut grid),
        );
        // Expected: split s0 into 2 new strokes, keep s1 untouched
        assert!(ops.len() > 4);
        assert_eq!(ops[ops.len() - 2], 1.0); // s1 idx
        assert_eq!(ops[ops.len() - 1], 0.0); // keep

        let kept = erase_fills_kept_indices(
            &[
                vec![vec![
                    Point::new(40.0, 15.0),
                    Point::new(50.0, 15.0),
                    Point::new(50.0, 25.0),
                    Point::new(40.0, 25.0),
                ]],
                vec![vec![
                    Point::new(500.0, 500.0),
                    Point::new(540.0, 500.0),
                    Point::new(540.0, 540.0),
                    Point::new(500.0, 540.0),
                ]],
            ],
            &eraser,
            10.0,
            EraseTarget::Fill,
        );
        assert_eq!(kept, vec![1]);
    }

    #[test]
    fn test_flood_fill_and_subtract() {
        let box_pts = vec![
            Point::new(100.0, 100.0),
            Point::new(300.0, 100.0),
            Point::new(300.0, 300.0),
            Point::new(100.0, 300.0),
        ];
        let contours = compute_fill_contours(
            Point::new(200.0, 200.0),
            Rect::new(50.0, 50.0, 300.0, 300.0),
            2.0,
            None,
            &[BarrierPolyline {
                mode: BarrierCurveMode::ClosedPolygon,
                line_width: 4.0,
                points: &box_pts,
            }],
            &[],
        )
        .expect("closed box should flood fill");
        assert!(!contours.is_empty());
        assert!(contours[0].len() >= 4);

        // Ellipse barrier fill
        let ell_contours = compute_fill_contours(
            Point::new(500.0, 500.0),
            Rect::new(400.0, 400.0, 200.0, 200.0),
            1.0,
            None,
            &[],
            &[BarrierEllipse {
                cx: 500.0,
                cy: 500.0,
                rx: 60.0,
                ry: 40.0,
                rotation: 0.25,
                line_width: 3.0,
            }],
        )
        .expect("rotated ellipse should flood fill");
        assert!(!ell_contours.is_empty());

        // Subtract cut square inside existing box
        let existing = vec![box_pts];
        let cut = vec![vec![
            Point::new(150.0, 150.0),
            Point::new(250.0, 150.0),
            Point::new(250.0, 250.0),
            Point::new(150.0, 250.0),
        ]];
        match subtract_fill_contours(&existing, &cut) {
            SubtractFillResult::Contours(res) => assert!(!res.is_empty()),
            _ => panic!("expected punched contour result"),
        }
    }

    #[test]
    fn test_flood_fill_cubic_bezier_barrier() {
        // Closed 0..100 square encoded as a pre-smoothed cubic Bézier point sequence [p0, cp1, cp2, p3, ...]
        let corners = [
            Point::new(0.0, 0.0),
            Point::new(100.0, 0.0),
            Point::new(100.0, 100.0),
            Point::new(0.0, 100.0),
            Point::new(0.0, 0.0),
        ];
        let mut cubic_pts = vec![corners[0]];
        for w in corners.windows(2) {
            let a = w[0];
            let b = w[1];
            cubic_pts.push(Point::new(a.x + (b.x - a.x) / 3.0, a.y + (b.y - a.y) / 3.0));
            cubic_pts.push(Point::new(a.x + 2.0 * (b.x - a.x) / 3.0, a.y + 2.0 * (b.y - a.y) / 3.0));
            cubic_pts.push(b);
        }
        let contours = compute_fill_contours(
            Point::new(50.0, 50.0),
            Rect::new(-20.0, -20.0, 140.0, 140.0),
            2.5,
            None,
            &[BarrierPolyline {
                mode: BarrierCurveMode::CubicBezier,
                line_width: 3.0,
                points: &cubic_pts,
            }],
            &[],
        )
        .expect("closed cubic bezier square should flood fill");
        assert_eq!(contours.len(), 1);
        assert!(crate::geometry::point_in_polygon(Point::new(50.0, 50.0), &contours[0]));
    }

    #[test]
    fn test_wb_codec_roundtrip_dedup_and_flags() {
        let img_bytes_a = vec![0x89u8, b'P', b'N', b'G', 1, 2, 3, 4, 5, 6];
        let pdf_bytes = vec![b'%', b'P', b'D', b'F', b'-', b'1', b'.', b'7'];
        let doc = WbDocument {
            strokes: vec![WbStroke {
                id: "s-1".into(),
                color: [0.1, 0.2, 0.3, 1.0],
                line_width: 3.5,
                preset_index: 1,
                is_eraser: false,
                is_catmull_rom: true,
                is_sharpie: false,
                is_highlighter: true,
                points: (0..20).map(|i| [i as f64 * 4.0, (i as f64).sin() * 10.0]).collect(),
                z_order: Some(10),
                group_id: None,
            }],
            images: vec![
                WbImage {
                    id: "img-1".into(),
                    position: [12.0, 34.0],
                    size: [200.0, 150.0],
                    rotation: 0.5,
                    blob_index: Some(0),
                    has_border: true,
                    blur_edges: false,
                    caption: "Diagram".into(),
                    z_order: Some(20),
                },
                WbImage {
                    id: "img-2".into(),
                    position: [50.0, 60.0],
                    size: [100.0, 100.0],
                    rotation: 0.0,
                    blob_index: Some(1), // duplicate of blob 0!
                    has_border: false,
                    blur_edges: true,
                    caption: String::new(),
                    z_order: None,
                },
            ],
            fills: vec![WbFill {
                id: "fill-1".into(),
                color: [1.0, 0.0, 0.0, 0.8],
                opacity: 0.8,
                preset_index: 0,
                contours: vec![vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0]]],
                z_order: Some(5),
                group_id: None,
            }],
            scenes: vec![WbScene {
                id: "sc-1".into(),
                name: "Overview".into(),
                center: [500.0, 400.0],
                scale: 1.25,
            }],
            shapes: vec![WbShape {
                id: "sh-1".into(),
                kind: 5,
                start: [10.0, 20.0],
                end: [110.0, 120.0],
                color: [0.0, 0.0, 0.0, 1.0],
                preset_index: 2,
                line_width: 2.0,
                is_filled: true,
                rotation: 0.1,
                start_binding: Some(WbShapeBinding {
                    shape_id: "sh-0".into(),
                    anchor: 2,
                }),
                end_binding: None,
                connector_style: 2,
                start_arrow_head: 1,
                end_arrow_head: 3,
                dash_style: 1,
                label: "Flows to".into(),
                z_order: Some(30),
                group_id: None,
            }],
            text_labels: vec![WbTextLabel {
                id: "txt-1".into(),
                text: "Hello Rust".into(),
                position: [200.0, 300.0],
                font_size: 18.0,
                color: [0.2, 0.2, 0.2, 1.0],
                preset_index: 0,
                is_bold: true,
                rotation: -0.25,
                z_order: Some(40),
            }],
            pdf_document: Some(WbPdfDocument {
                pdf_blob_index: Some(2),
                page_gap: 16.0,
                scroll_mode: 1,
                appearance_mode: 2,
                page_sizes: vec![[612.0, 792.0], [612.0, 792.0]],
                extras_json: Some("{\"highlights\":[]}".into()),
            }),
            markdown_json: Some("{\"markdown\":\"# Hi\"}".into()),
        };

        let encoded = encode_wb(&doc, &[&img_bytes_a, &img_bytes_a, &pdf_bytes]).expect("encode");
        assert!(is_binary_wb(&encoded));
        let flags = u16::from_le_bytes([encoded[6], encoded[7]]);
        assert_ne!(flags & FLAG_Z_ORDER, 0);
        assert_eq!(flags & FLAG_GROUP_IDS, 0);

        let decoded = decode_wb(&encoded).expect("decode");
        // Both images deduped to unique blob 0; pdf is unique blob 1
        assert_eq!(decoded.blobs.len(), 2);
        assert_eq!(decoded.blobs[0], img_bytes_a.as_slice());
        assert_eq!(decoded.blobs[1], pdf_bytes.as_slice());
        assert_eq!(decoded.document.images[0].blob_index, Some(0));
        assert_eq!(decoded.document.images[1].blob_index, Some(0));
        assert_eq!(
            decoded.document.pdf_document.as_ref().unwrap().pdf_blob_index,
            Some(1)
        );
        assert_eq!(decoded.document.strokes, doc.strokes);
        assert_eq!(decoded.document.shapes, doc.shapes);
        assert_eq!(decoded.document.text_labels, doc.text_labels);
        assert_eq!(decoded.document.scenes, doc.scenes);
        assert_eq!(decoded.document.fills, doc.fills);
        assert_eq!(decoded.document.markdown_json, doc.markdown_json);
    }

    #[test]
    fn test_wb_codec_errors() {
        assert_eq!(decode_wb(b"BAD!").err(), Some(CodecError::TruncatedData));
        assert_eq!(
            decode_wb(b"JSON01234567890123").err(),
            Some(CodecError::InvalidMagic)
        );
        let mut bad_ver = vec![b'T', b'B', b'W', b'B', 9, 0];
        bad_ver.extend_from_slice(&[0u8; 10]);
        assert_eq!(
            decode_wb(&bad_ver).err(),
            Some(CodecError::UnsupportedVersion)
        );
    }

    #[test]
    fn test_oversized_spatial_grid_and_default_arrow_head() {
        let mut grid = SpatialHashGrid::new(128.0);
        grid.rebuild(&[
            Rect::new(-1000.0, 200.0, 13000.0, 10.0),
            Rect::new(10.0, 10.0, 20.0, 20.0),
        ]);
        // Far right tail of oversized stroke must be found
        assert_eq!(
            grid.query_indices(Rect::new(11400.0, 180.0, 200.0, 60.0)),
            vec![0]
        );
        // Invalid/zero-size bounds filtered by bounds_at
        grid.append_bounds(&[Rect::new(0.0, 0.0, 0.0, 0.0)]);
        assert_eq!(grid.bounds_at(2), None);

        // Arrow shape (kind == 5) with default end_arrow_head == 1 should omit extras flag
        let doc = WbDocument {
            shapes: vec![WbShape {
                id: "arrow-default".into(),
                kind: 5,
                start: [0.0, 0.0],
                end: [50.0, 50.0],
                color: [0.0, 0.0, 0.0, 1.0],
                preset_index: 0,
                line_width: 2.0,
                is_filled: false,
                rotation: 0.0,
                start_binding: None,
                end_binding: None,
                connector_style: 0,
                start_arrow_head: 0,
                end_arrow_head: 1,
                dash_style: 0,
                label: "   ".into(),
                z_order: None,
                group_id: None,
            }],
            ..Default::default()
        };
        let encoded = encode_wb(&doc, &[]).expect("encode default arrow");
        let decoded = decode_wb(&encoded).expect("decode default arrow");
        assert_eq!(decoded.document.shapes[0].end_arrow_head, 1);
        assert_eq!(decoded.document.shapes[0].label, "");

        // Bit-exact f64 meta+floats split roundtrip (e.g. 0.9801076054573059)
        let exact_doc = WbDocument {
            fills: vec![WbFill {
                id: "fill-exact".into(),
                color: [0.1907230019569397, 0.9801076054573059, 0.47457998991012573, 1.0],
                opacity: 0.75,
                preset_index: 0,
                contours: vec![vec![[1.25, -3.5], [4.0, 5.0], [1.25, 5.0]]],
                z_order: Some(1),
                group_id: None,
            }],
            ..Default::default()
        };
        let (meta, floats) = exact_doc.clone().into_meta_and_floats();
        let rebuilt = WbDocument::from_meta_and_floats(meta, &floats).expect("rebuild exact doc");
        assert_eq!(rebuilt.fills[0].color[1].to_bits(), exact_doc.fills[0].color[1].to_bits());
        assert_eq!(rebuilt, exact_doc);
    }

    #[test]
    fn test_smooth_catmull_rom_pinned_endpoints_and_sharp_corners() {
        // Dense 90° L-corner path: (0,0) -> (50,0) -> (50,50)
        let pts = vec![
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(25.0, 0.0),
            Point::new(40.0, 0.0),
            Point::new(50.0, 0.0), // 90° corner at index 4
            Point::new(50.0, 10.0),
            Point::new(50.0, 25.0),
            Point::new(50.0, 40.0),
            Point::new(50.0, 50.0),
        ];
        let bez = smooth_catmull_rom(&pts);
        assert_eq!(bez.len(), 1 + (pts.len() - 1) * 3);

        // Endpoints must be pinned bit-identically
        assert_eq!(bez[0], pts[0]);
        assert_eq!(*bez.last().unwrap(), *pts.last().unwrap());

        // Corner anchor at segment 3 end / segment 4 start is bez[4 * 3] == bez[12]
        let corner_anchor = bez[12];
        assert!(
            (corner_anchor.x - 50.0).abs() < 1e-12 && (corner_anchor.y - 0.0).abs() < 1e-12,
            "90-degree corner vertex must not be rounded off: {:?}",
            corner_anchor
        );

        // Incoming cp2 (bez[11]) must lie strictly on horizontal chord y == 0 (45° chord tangent rule)
        let incoming_cp2 = bez[11];
        assert!((incoming_cp2.y - 0.0).abs() < 1e-12);
        assert!(incoming_cp2.x < 50.0 && incoming_cp2.x > 40.0);

        // Outgoing cp1 (bez[13]) must lie strictly on vertical chord x == 50
        let outgoing_cp1 = bez[13];
        assert!((outgoing_cp1.x - 50.0).abs() < 1e-12);
        assert!(outgoing_cp1.y > 0.0 && outgoing_cp1.y < 10.0);

        // Asymmetric segment ratio > 4.5 must not drag vertex into long chord
        let asym = vec![
            Point::new(0.0, 0.0),
            Point::new(100.0, 0.0),
            Point::new(104.0, 0.2),
        ];
        let asym_bez = smooth_catmull_rom(&asym);
        assert_eq!(asym_bez[3], Point::new(100.0, 0.0));
    }

    #[test]
    fn test_smooth_catmull_rom_c1_continuity_on_curved_arcs_and_taubin_smoothing() {
        // 55° curved bend must stay C1 tangent-continuous (incoming & outgoing Bézier handles collinear)
        let angle = 55.0 * PI / 180.0;
        let curve = vec![
            Point::new(0.0, 0.0),
            Point::new(12.0, 0.0),
            Point::new(12.0 + 12.0 * angle.cos(), 12.0 * angle.sin()),
            Point::new(12.0 + 12.0 * angle.cos() + 12.0 * (2.0 * angle).cos(), 12.0 * angle.sin() + 12.0 * (2.0 * angle).sin()),
        ];
        let bez = smooth_catmull_rom(&curve);
        let anchor = bez[3];
        let cp_in = bez[2];
        let cp_out = bez[4];
        let v_in_x = anchor.x - cp_in.x;
        let v_in_y = anchor.y - cp_in.y;
        let v_out_x = cp_out.x - anchor.x;
        let v_out_y = cp_out.y - anchor.y;
        let l_in = v_in_x.hypot(v_in_y);
        let l_out = v_out_x.hypot(v_out_y);
        let cos_join = (v_in_x * v_out_x + v_in_y * v_out_y) / (l_in * l_out);
        assert!(cos_join > 0.999, "55° curve vertex must be C1 continuous, got cos={}", cos_join);

        // No-op guards
        let short = vec![Point::new(0.0, 0.0), Point::new(10.0, 0.0), Point::new(20.0, 5.0)];
        assert_eq!(smooth_stroke_points(&short, 0.8), short);

        // Realistic hand-tremor jitter (~41° wobble) reduces monotonically from 0% (old 50%) -> 50% (old 100%) -> 100% (ultra)
        let zigzag: Vec<Point> = (0..16)
            .map(|i| Point::new(i as f64 * 4.0, if i % 2 == 0 { 0.0 } else { 1.5 }))
            .collect();
        let s0 = smooth_stroke_points(&zigzag, 0.0);
        let s50 = smooth_stroke_points(&zigzag, 0.5);
        let s100 = smooth_stroke_points(&zigzag, 1.0);
        for res in [&s0, &s50, &s100] {
            assert_eq!(res[0], zigzag[0]);
            assert_eq!(*res.last().unwrap(), *zigzag.last().unwrap());
        }
        let energy = |pts: &[Point]| -> f64 {
            pts.windows(2).map(|w| (w[1].y - w[0].y).abs()).sum()
        };
        assert!(energy(&s0) < energy(&zigzag));
        assert!(energy(&s50) < energy(&s0));
        assert!(energy(&s100) < energy(&s50));

        // Medium-frequency hand wobble wave reduces substantially above 50%
        let wobble: Vec<Point> = (0..36)
            .map(|i| Point::new(i as f64 * 4.0, 3.0 * ((i as f64) * PI / 3.0).sin()))
            .collect();
        let w0 = smooth_stroke_points(&wobble, 0.0);
        let w50 = smooth_stroke_points(&wobble, 0.5);
        let w100 = smooth_stroke_points(&wobble, 1.0);
        assert!(energy(&w0) < energy(&wobble));
        assert!(energy(&w50) < energy(&w0));
        assert!(
            energy(&w100) < energy(&w50) * 0.8,
            "Expected substantial extra wobble smoothing at 100%: w50={}, w100={}",
            energy(&w50),
            energy(&w100)
        );

        // 90° sharp corner remains crisp
        let corner = vec![
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(20.0, 0.0),
            Point::new(30.0, 0.0),
            Point::new(30.0, 10.0),
            Point::new(30.0, 20.0),
            Point::new(30.0, 30.0),
        ];
        let corner_s = smooth_stroke_points(&corner, 1.0);
        assert!((corner_s[3].x - 30.0).abs() < 1e-12 && (corner_s[3].y - 0.0).abs() < 1e-12);

        // Circle shrink-free check: average radius remains > 92% even at max smoothing
        let r = 40.0;
        let circle: Vec<Point> = (0..36)
            .map(|i| {
                let a = (i as f64 / 35.0) * 2.0 * PI;
                Point::new(100.0 + r * a.cos(), 100.0 + r * a.sin())
            })
            .collect();
        let circle_s = smooth_stroke_points(&circle, 1.0);
        let avg_r: f64 = circle_s.iter().map(|p| (p.x - 100.0).hypot(p.y - 100.0)).sum::<f64>() / circle_s.len() as f64;
        assert!(avg_r > r * 0.92, "Taubin smoothing must stay shrink-free, avg_r={}", avg_r);
    }

    #[test]
    fn test_flood_fill_non_finite_and_extreme_coords() {
        let pathological_pts = [
            Point::new(0.0, 0.0),
            Point::new(f64::NAN, 50.0),
            Point::new(f64::INFINITY, f64::NEG_INFINITY),
            Point::new(100.0, 0.0),
            Point::new(1e300, -1e300),
            Point::new(-1e300, 1e300),
            Point::new(100.0, 100.0),
        ];
        for mode in [
            BarrierCurveMode::Polyline,
            BarrierCurveMode::ClosedPolygon,
            BarrierCurveMode::CatmullRomStroke,
            BarrierCurveMode::QuadSplineStroke,
            BarrierCurveMode::CubicBezier,
        ] {
            // Must terminate rapidly without infinite recursion or panic
            let _ = compute_fill_contours(
                Point::new(50.0, 50.0),
                Rect::new(0.0, 0.0, 200.0, 200.0),
                2.0,
                None,
                &[BarrierPolyline {
                    mode,
                    line_width: 3.0,
                    points: &pathological_pts,
                }],
                &[BarrierEllipse {
                    cx: f64::NAN,
                    cy: 50.0,
                    rx: f64::INFINITY,
                    ry: 20.0,
                    rotation: f64::NAN,
                    line_width: 2.0,
                }],
            );
        }

        // Invalid / non-finite / huge regions and tap points must safely return None
        assert!(compute_fill_contours(
            Point::new(f64::NAN, 10.0),
            Rect::new(0.0, 0.0, 100.0, 100.0),
            2.0,
            None,
            &[],
            &[],
        )
        .is_none());
        assert!(compute_fill_contours(
            Point::new(10.0, 10.0),
            Rect::new(0.0, 0.0, f64::INFINITY, 100.0),
            2.0,
            None,
            &[],
            &[],
        )
        .is_none());
        assert!(compute_fill_contours(
            Point::new(10.0, 10.0),
            Rect::new(0.0, 0.0, 1e308, 1e308),
            2.0,
            None,
            &[],
            &[],
        )
        .is_none());

        // subtract_fill_contours with NaN, Infinity, and 1e300 coordinates
        let nan_contours = vec![vec![
            Point::new(f64::NAN, f64::NAN),
            Point::new(f64::INFINITY, 0.0),
        ]];
        let valid_box = vec![vec![
            Point::new(0.0, 0.0),
            Point::new(50.0, 0.0),
            Point::new(50.0, 50.0),
            Point::new(0.0, 50.0),
        ]];
        assert!(matches!(
            subtract_fill_contours(&nan_contours, &valid_box),
            SubtractFillResult::Empty
        ));
        assert!(matches!(
            subtract_fill_contours(&valid_box, &nan_contours),
            SubtractFillResult::Unchanged
        ));

        let extreme_box = vec![vec![
            Point::new(0.0, 0.0),
            Point::new(1e300, 0.0),
            Point::new(1e300, 1e300),
            Point::new(0.0, 1e300),
        ]];
        let extreme_cut = vec![vec![
            Point::new(2e299, 2e299),
            Point::new(8e299, 2e299),
            Point::new(8e299, 8e299),
            Point::new(2e299, 8e299),
        ]];
        let _ = subtract_fill_contours(&extreme_box, &extreme_cut);

        let overflow_span = vec![vec![
            Point::new(-1e308, -1e308),
            Point::new(1e308, 1e308),
            Point::new(-1e308, 1e308),
        ]];
        assert!(matches!(
            subtract_fill_contours(&overflow_span, &overflow_span),
            SubtractFillResult::Empty
        ));
    }

    #[test]
    fn test_wb_codec_group_ids_roundtrip() {
        let doc = WbDocument {
            strokes: vec![
                WbStroke {
                    id: "s-ungrouped".into(),
                    color: [0.0, 0.0, 0.0, 1.0],
                    line_width: 2.0,
                    preset_index: 0,
                    is_eraser: false,
                    is_catmull_rom: true,
                    is_sharpie: false,
                    is_highlighter: false,
                    points: vec![[0.0, 0.0], [10.0, 10.0]],
                    z_order: Some(1),
                    group_id: None,
                },
                WbStroke {
                    id: "s-grouped".into(),
                    color: [0.2, 0.4, 0.6, 1.0],
                    line_width: 3.0,
                    preset_index: 1,
                    is_eraser: false,
                    is_catmull_rom: false,
                    is_sharpie: true,
                    is_highlighter: false,
                    points: vec![[20.0, 20.0], [30.0, 40.0]],
                    z_order: Some(2),
                    group_id: Some("grp-alpha".into()),
                },
            ],
            fills: vec![WbFill {
                id: "f-grouped".into(),
                color: [1.0, 0.5, 0.0, 0.9],
                opacity: 0.9,
                preset_index: 2,
                contours: vec![vec![[0.0, 0.0], [20.0, 0.0], [20.0, 20.0]]],
                z_order: Some(3),
                group_id: Some("grp-alpha".into()),
            }],
            shapes: vec![
                WbShape {
                    id: "sh-grouped".into(),
                    kind: 1,
                    start: [5.0, 5.0],
                    end: [50.0, 50.0],
                    color: [0.1, 0.2, 0.3, 1.0],
                    preset_index: 0,
                    line_width: 2.0,
                    is_filled: false,
                    rotation: 0.0,
                    start_binding: None,
                    end_binding: None,
                    connector_style: 0,
                    start_arrow_head: 0,
                    end_arrow_head: 0,
                    dash_style: 0,
                    label: String::new(),
                    z_order: Some(4),
                    group_id: Some("grp-beta".into()),
                },
                WbShape {
                    id: "sh-ungrouped".into(),
                    kind: 2,
                    start: [60.0, 60.0],
                    end: [90.0, 90.0],
                    color: [0.1, 0.2, 0.3, 1.0],
                    preset_index: 0,
                    line_width: 2.0,
                    is_filled: true,
                    rotation: 0.0,
                    start_binding: None,
                    end_binding: None,
                    connector_style: 0,
                    start_arrow_head: 0,
                    end_arrow_head: 0,
                    dash_style: 0,
                    label: String::new(),
                    z_order: None,
                    group_id: None,
                },
            ],
            ..Default::default()
        };

        // Binary TBWB roundtrip
        let encoded = encode_wb(&doc, &[]).expect("encode grouped doc");
        let flags = u16::from_le_bytes([encoded[6], encoded[7]]);
        assert_ne!(flags & FLAG_GROUP_IDS, 0);

        let decoded = decode_wb(&encoded).expect("decode grouped doc");
        assert_eq!(decoded.document, doc);

        // Meta JSON + float64 split FFI roundtrip
        let (meta, floats) = decoded.document.into_meta_and_floats();
        let json = serde_json::to_string(&meta).expect("serialize meta json");
        assert!(json.contains("\"groupId\":\"grp-alpha\""));
        assert!(json.contains("\"groupId\":\"grp-beta\""));
        let parsed_meta: WbMetaDoc = serde_json::from_str(&json).expect("deserialize meta json");
        let rebuilt = WbDocument::from_meta_and_floats(parsed_meta, &floats).expect("rebuild grouped");
        assert_eq!(rebuilt, doc);
    }

    #[test]
    fn test_wb_codec_oom_nan_and_trailing_bytes_hardening() {
        // 1. OOM capacity mismatch in from_meta_and_floats must fail immediately before allocating
        let oom_meta = WbMetaDoc {
            strokes: vec![WbStrokeMeta {
                id: "oom".into(),
                preset_index: 0,
                is_eraser: false,
                is_catmull_rom: false,
                is_sharpie: false,
                is_highlighter: false,
                point_count: usize::MAX / 4,
                z_order: None,
                group_id: None,
            }],
            ..Default::default()
        };
        assert_eq!(
            WbDocument::from_meta_and_floats(oom_meta, &[0.0, 0.0, 0.0, 1.0, 2.0]).err(),
            Some(CodecError::InvalidInput)
        );

        // 2. Trailing unconsumed floats in from_meta_and_floats must be rejected
        assert_eq!(
            WbDocument::from_meta_and_floats(WbMetaDoc::default(), &[1.0]).err(),
            Some(CodecError::InvalidInput)
        );

        // 3. Non-finite f64 (NaN / ±Infinity) in from_meta_and_floats must be rejected
        for bad_val in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let single_meta = WbMetaDoc {
                strokes: vec![WbStrokeMeta {
                    id: "bad-float".into(),
                    preset_index: 0,
                    is_eraser: false,
                    is_catmull_rom: false,
                    is_sharpie: false,
                    is_highlighter: false,
                    point_count: 1,
                    z_order: None,
                    group_id: None,
                }],
                ..Default::default()
            };
            assert_eq!(
                WbDocument::from_meta_and_floats(
                    single_meta,
                    &[0.0, 0.0, 0.0, 1.0, 2.0, bad_val, 0.0]
                )
                .err(),
                Some(CodecError::InvalidInput)
            );
        }

        // 4. Trailing bytes after blob table in decode_wb must be rejected
        let valid_doc = WbDocument {
            strokes: vec![WbStroke {
                id: "s1".into(),
                color: [0.0, 0.0, 0.0, 1.0],
                line_width: 2.0,
                preset_index: 0,
                is_eraser: false,
                is_catmull_rom: false,
                is_sharpie: false,
                is_highlighter: false,
                points: vec![[1.0, 2.0]],
                z_order: None,
                group_id: None,
            }],
            ..Default::default()
        };
        let mut with_trailing = encode_wb(&valid_doc, &[]).expect("encode valid");
        with_trailing.push(0xAA);
        assert_eq!(
            decode_wb(&with_trailing).err(),
            Some(CodecError::InvalidLength)
        );

        // 5. Binary NaN float payload in uncompressed TBWB must be rejected
        let mut raw_vec = Vec::new();
        // 6 section counts: 1 stroke, 0 others
        raw_vec.extend_from_slice(&1u32.to_le_bytes());
        for _ in 0..5 {
            raw_vec.extend_from_slice(&0u32.to_le_bytes());
        }
        // Stroke: id="s" (len 1 + 's'), color=[0,0,0,1], line_width=NaN, preset=0, flags=0, pt_count=0
        raw_vec.extend_from_slice(&1u32.to_le_bytes());
        raw_vec.push(b's');
        for c in [0.0f64, 0.0, 0.0, 1.0] {
            raw_vec.extend_from_slice(&c.to_le_bytes());
        }
        raw_vec.extend_from_slice(&f64::NAN.to_le_bytes());
        raw_vec.extend_from_slice(&0i32.to_le_bytes());
        raw_vec.push(0u8);
        raw_vec.extend_from_slice(&0u32.to_le_bytes());

        let mut nan_tbwb = Vec::new();
        nan_tbwb.extend_from_slice(b"TBWB");
        nan_tbwb.extend_from_slice(&2u16.to_le_bytes()); // version 2
        nan_tbwb.extend_from_slice(&0u16.to_le_bytes()); // flags = 0 (uncompressed)
        let vlen = raw_vec.len() as u32;
        nan_tbwb.extend_from_slice(&vlen.to_le_bytes());
        nan_tbwb.extend_from_slice(&vlen.to_le_bytes());
        nan_tbwb.extend_from_slice(&raw_vec);
        nan_tbwb.extend_from_slice(&0u32.to_le_bytes()); // 0 blobs
        assert_eq!(decode_wb(&nan_tbwb).err(), Some(CodecError::InvalidInput));

        // 6. Excessive section count (> MAX_ITEMS_PER_SECTION) rejected with InvalidLength
        let mut bomb_vec = vec![0u8; 24];
        bomb_vec[0..4].copy_from_slice(&300_000u32.to_le_bytes());
        bomb_vec.resize(300_000 * 44 + 24, 0u8);
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut encoder, &bomb_vec).unwrap();
        let compressed_bomb = encoder.finish().unwrap();
        let mut bomb_tbwb = Vec::new();
        bomb_tbwb.extend_from_slice(b"TBWB");
        bomb_tbwb.extend_from_slice(&2u16.to_le_bytes());
        bomb_tbwb.extend_from_slice(&1u16.to_le_bytes()); // FLAG_VECTOR_DEFLATE
        bomb_tbwb.extend_from_slice(&(compressed_bomb.len() as u32).to_le_bytes());
        bomb_tbwb.extend_from_slice(&(bomb_vec.len() as u32).to_le_bytes());
        bomb_tbwb.extend_from_slice(&compressed_bomb);
        bomb_tbwb.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(decode_wb(&bomb_tbwb).err(), Some(CodecError::InvalidLength));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn test_ffi_c_bounds_and_alignment_hardening() {
        use crate::ffi_c::{
            tc_compute_fill_contours, tc_erase_fills_kept_indices, tc_erase_strokes_ops,
            tc_free_contour_buffer, tc_free_f64_buffer, tc_free_u32_buffer,
            tc_subtract_fill_contours, TcPoint, TcRect,
        };

        // 1. Counts exceeding supplied buffer length in tc_compute_fill_contours -> safely empty
        let pts = [
            TcPoint { x: 0.0, y: 0.0 },
            TcPoint { x: 100.0, y: 0.0 },
        ];
        let bad_counts = [100u32];
        let widths = [2.0f64];
        let modes = [1u8];
        let bad_fill = tc_compute_fill_contours(
            TcPoint { x: 50.0, y: 50.0 },
            TcRect {
                x: -10.0,
                y: -10.0,
                width: 120.0,
                height: 120.0,
            },
            2.0,
            false,
            TcRect {
                x: 0.0,
                y: 0.0,
                width: 0.0,
                height: 0.0,
            },
            pts.as_ptr(),
            pts.len(),
            bad_counts.as_ptr(),
            widths.as_ptr(),
            modes.as_ptr(),
            1,
            std::ptr::null(),
            0,
        );
        assert_eq!(bad_fill.contour_count, 0);
        tc_free_contour_buffer(bad_fill);

        // 2. Misaligned pointer in tc_erase_strokes_ops -> safely returns empty buffer
        let mut raw_bytes = [0u8; 64];
        let misaligned_pts = unsafe { raw_bytes.as_mut_ptr().add(1) as *const TcPoint };
        let s_counts = [2u32];
        let s_flags = [0u8];
        let eraser = [TcPoint { x: 0.0, y: 0.0 }, TcPoint { x: 10.0, y: 10.0 }];
        let ops = tc_erase_strokes_ops(
            misaligned_pts,
            2,
            s_counts.as_ptr(),
            widths.as_ptr(),
            s_flags.as_ptr(),
            1,
            eraser.as_ptr(),
            eraser.len(),
            8.0,
            0,
            0,
            std::ptr::null_mut(),
        );
        assert_eq!(ops.len, 0);
        tc_free_f64_buffer(ops);

        // 3. Overflowing counts in tc_erase_fills_kept_indices -> safely clamped without OOB read
        let c_counts = [u32::MAX];
        let f_counts = [1u32];
        let distant_eraser = [
            TcPoint { x: 500.0, y: 500.0 },
            TcPoint { x: 510.0, y: 510.0 },
        ];
        let kept = tc_erase_fills_kept_indices(
            pts.as_ptr(),
            pts.len(),
            c_counts.as_ptr(),
            f_counts.as_ptr(),
            1,
            distant_eraser.as_ptr(),
            distant_eraser.len(),
            4.0,
            4,
        );
        assert_eq!(kept.len, 1);
        tc_free_u32_buffer(kept);

        let erased = tc_erase_fills_kept_indices(
            pts.as_ptr(),
            pts.len(),
            c_counts.as_ptr(),
            f_counts.as_ptr(),
            1,
            eraser.as_ptr(),
            eraser.len(),
            4.0,
            4,
        );
        assert_eq!(erased.len, 0);
        tc_free_u32_buffer(erased);

        // 4. tc_subtract_fill_contours initializes out_status = 0 even on invalid buffer length
        let mut status = 99u8;
        let sub = tc_subtract_fill_contours(
            pts.as_ptr(),
            pts.len(),
            bad_counts.as_ptr(),
            1,
            pts.as_ptr(),
            pts.len(),
            bad_counts.as_ptr(),
            1,
            &mut status,
        );
        assert_eq!(status, 0);
        assert_eq!(sub.contour_count, 0);
        tc_free_contour_buffer(sub);
    }
}
