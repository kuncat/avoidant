//! The C boundary the Apple TV app (`kuncat.com/tv/apple`) links: Avoidant's map generator,
//! asked for a map by its name in the server's catalog. tvOS has no web view, so the app cannot
//! run the browser build; it draws the same map from the same generator.

use std::cell::RefCell;
use std::ffi::{CStr, CString, c_char};

use avoidant::{GameOptions, MapData, generate_map_data};

/// The options of every map a multiplayer host can choose, as the browser reads them.
const MAPS: &str = include_str!("../../../src/lib/multiplayer/maps.json");

pub struct AvoidantMap {
    data: MapData,
    cells: CString,
}

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::default());
}

/// The catalog map `name`, its surface cut `subdivisions` times a cell triangle, and whether
/// it is flat.
pub fn generate(name: &str, subdivisions: u32) -> Result<(MapData, bool), String> {
    let maps: serde_json::Value = serde_json::from_str(MAPS).map_err(|e| e.to_string())?;
    let mut options = maps
        .get(name)
        .cloned()
        .ok_or_else(|| format!("No map named {name}"))?;
    let flat = options["shape"]["kind"] == "flat";
    options["terrainSubdivisions"] = subdivisions.into();
    let options: GameOptions = serde_json::from_value(options).map_err(|e| e.to_string())?;
    Ok((generate_map_data(&options)?, flat))
}

/// The names of the catalog's maps.
pub fn names() -> Vec<String> {
    serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(MAPS)
        .map(|maps| maps.keys().cloned().collect())
        .unwrap_or_default()
}

fn build(name: &str, subdivisions: u32) -> Result<AvoidantMap, String> {
    let (data, flat) = generate(name, subdivisions)?;
    let cells = serde_json::json!({
        "cells": data.cells,
        "surfaceArea": data.surface_area,
        "boundsRadius": data.bounds_radius,
        "flat": flat,
    });
    let cells = CString::new(cells.to_string()).map_err(|e| e.to_string())?;
    Ok(AvoidantMap { data, cells })
}

/// # Safety
/// `name` is null or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn avoidant_map_generate(
    name: *const c_char,
    subdivisions: u32,
) -> *mut AvoidantMap {
    let made = if name.is_null() {
        Err("No map name".to_owned())
    } else {
        // SAFETY: the caller passes a NUL-terminated string.
        unsafe { CStr::from_ptr(name) }
            .to_str()
            .map_err(|e| e.to_string())
            .and_then(|name| build(name, subdivisions))
    };
    match made {
        Ok(map) => Box::into_raw(Box::new(map)),
        Err(error) => {
            LAST_ERROR.with(|last| {
                *last.borrow_mut() = CString::new(error.replace('\0', " ")).unwrap_or_default();
            });
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// `map` is null or came from `avoidant_map_generate` and has not been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn avoidant_map_free(map: *mut AvoidantMap) {
    if !map.is_null() {
        // SAFETY: the caller owns the map and gives it up here.
        drop(unsafe { Box::from_raw(map) });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn avoidant_last_error() -> *const c_char {
    LAST_ERROR.with(|last| last.borrow().as_ptr())
}

/// # Safety
/// `map` came from `avoidant_map_generate` and has not been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn avoidant_map_cells(map: *const AvoidantMap) -> *const c_char {
    // SAFETY: the caller passes a live map.
    unsafe { &*map }.cells.as_ptr()
}

macro_rules! buffer {
    ($name:ident, $field:ident, $kind:ty, $per:expr) => {
        /// # Safety
        /// `map` came from `avoidant_map_generate` and has not been freed; `count` is null or
        /// points to a `usize`.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(map: *const AvoidantMap, count: *mut usize) -> *const $kind {
            // SAFETY: the caller passes a live map.
            let values = &unsafe { &*map }.data.terrain.$field;
            if !count.is_null() {
                // SAFETY: the caller passes a place for the count.
                unsafe { *count = values.len() / $per };
            }
            values.as_ptr()
        }
    };
}
buffer!(avoidant_map_positions, positions, f32, 3);
buffer!(avoidant_map_normals, normals, f32, 3);
buffer!(avoidant_map_cell_indices, cell_indices, u32, 1);
buffer!(avoidant_map_heights, heights, f32, 1);
