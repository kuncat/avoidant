//! The map the Apple TV app generates is the one the server plays the match on: every catalog
//! map's cells neighbor each other exactly as the server's catalog says, whatever the terrain
//! cut. The app refuses a map whose neighbors differ, as the browser does.

use std::ffi::{CStr, CString};

use avoidant_apple::{
    avoidant_last_error, avoidant_map_cell_indices, avoidant_map_cells, avoidant_map_free,
    avoidant_map_generate, avoidant_map_heights, avoidant_map_normals, avoidant_map_positions,
    generate, names,
};

const CATALOG: &str = include_str!("../../../server/src/catalog.json");

#[test]
fn every_catalog_map_has_the_servers_neighbors() {
    let catalog: serde_json::Value = serde_json::from_str(CATALOG).unwrap();
    let maps: serde_json::Value =
        serde_json::from_str(include_str!("../../../src/lib/multiplayer/maps.json")).unwrap();
    let listed = names();
    assert_eq!(listed.len(), catalog.as_object().unwrap().len());
    for name in listed {
        let (map, flat) = generate(&name, 1).unwrap();
        let cells = serde_json::to_value(&map.cells).unwrap();
        let neighbors: Vec<&serde_json::Value> = cells
            .as_array()
            .unwrap()
            .iter()
            .map(|cell| &cell["neighbors"])
            .collect();
        let expected: Vec<&serde_json::Value> = catalog[&name]["neighbors"]
            .as_array()
            .unwrap()
            .iter()
            .collect();
        assert_eq!(neighbors, expected, "{name}");
        assert_eq!(flat, name.starts_with("flat"), "{name}");
        // The app cuts its terrain by the number of cells the server's snapshot holds.
        assert_eq!(
            map.cells.len() as u64,
            maps[&name]["numCells"].as_u64().unwrap(),
            "{name}"
        );
    }
}

#[test]
fn the_c_boundary_hands_over_cells_and_parallel_terrain_buffers() {
    let name = CString::new("small").unwrap();
    // SAFETY: a NUL-terminated name; the map is freed below.
    let map = unsafe { avoidant_map_generate(name.as_ptr(), 2) };
    assert!(!map.is_null());
    // SAFETY: `map` is live until `avoidant_map_free`.
    unsafe {
        let cells: serde_json::Value =
            serde_json::from_str(CStr::from_ptr(avoidant_map_cells(map)).to_str().unwrap())
                .unwrap();
        assert_eq!(cells["cells"].as_array().unwrap().len(), 80);
        assert_eq!(cells["flat"], false);
        assert!(cells["boundsRadius"].as_f64().unwrap() > 0.0);
        assert!(cells["surfaceArea"].as_f64().unwrap() > 0.0);
        let (mut positions, mut normals, mut indices, mut heights) = (0, 0, 0, 0);
        assert!(!avoidant_map_positions(map, &mut positions).is_null());
        assert!(!avoidant_map_normals(map, &mut normals).is_null());
        let owners = avoidant_map_cell_indices(map, &mut indices);
        assert!(!avoidant_map_heights(map, &mut heights).is_null());
        assert!(positions > 0 && positions % 3 == 0, "whole triangles");
        assert_eq!(
            (normals, indices, heights),
            (positions, positions, positions)
        );
        assert!(
            std::slice::from_raw_parts(owners, indices)
                .iter()
                .all(|&cell| cell < 80)
        );
        avoidant_map_free(map);
    }
}

#[test]
fn a_finer_cut_has_more_triangles_and_the_same_cells() {
    let (coarse, _) = generate("medium", 1).unwrap();
    let (fine, _) = generate("medium", 4).unwrap();
    assert_eq!(coarse.cells.len(), fine.cells.len());
    assert_eq!(
        fine.terrain.positions.len(),
        coarse.terrain.positions.len() * 16
    );
}

#[test]
fn an_unknown_map_is_refused_with_a_reason() {
    let name = CString::new("moon").unwrap();
    // SAFETY: a NUL-terminated name.
    let map = unsafe { avoidant_map_generate(name.as_ptr(), 1) };
    assert!(map.is_null());
    // SAFETY: the error string is valid until the next call on this thread.
    let reason = unsafe { CStr::from_ptr(avoidant_last_error()) };
    assert_eq!(reason.to_str().unwrap(), "No map named moon");
}
