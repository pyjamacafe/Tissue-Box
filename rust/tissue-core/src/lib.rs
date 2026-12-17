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
        smooth_catmull_rom, snap_rotation_angle, stroke_bounds, EraseMode, EraseTarget, Point,
        Rect, SpatialHashGrid, StrokeDescriptor,
    };
    use crate::wb_codec::{
        decode_wb, encode_wb, is_binary_wb, CodecError, WbDocument, WbFill, WbImage,
        WbPdfDocument, WbScene, WbShape, WbShapeBinding, WbStroke, WbTextLabel, FLAG_Z_ORDER,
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
            }],
            ..Default::default()
        };
        let (meta, floats) = exact_doc.into_meta_and_floats();
        let rebuilt = WbDocument::from_meta_and_floats(meta, &floats).expect("rebuild exact doc");
        assert_eq!(rebuilt.fills[0].color[1].to_bits(), exact_doc.fills[0].color[1].to_bits());
        assert_eq!(rebuilt, exact_doc);
    }
}
