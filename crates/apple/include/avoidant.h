// Avoidant's map generator for the Apple TV app: the map a match is played on, by its name in
// the server's catalog, as the browser generates it. Built by `just apple::xcframework`.
#ifndef AVOIDANT_H
#define AVOIDANT_H

#include <stddef.h>
#include <stdint.h>

typedef struct AvoidantMap AvoidantMap;

// The map named `name` in the catalog, its surface cut `subdivisions` times a cell triangle.
// Null when the catalog has no such map or it cannot be generated; `avoidant_last_error` says
// why. Free with `avoidant_map_free`.
AvoidantMap *avoidant_map_generate(const char *name, uint32_t subdivisions);
void avoidant_map_free(AvoidantMap *map);

// Why the last `avoidant_map_generate` on this thread returned null. Valid until the next call.
const char *avoidant_last_error(void);

// The cells, surface area, bounds radius and whether the map is flat, as JSON:
// {"cells":[{"vertices":[[x,y,z]],"neighbors":[n],"centroid":[x,y,z],"normal":[x,y,z]}],
//  "surfaceArea":a,"boundsRadius":r,"flat":bool}. Owned by the map.
const char *avoidant_map_cells(const AvoidantMap *map);

// The terrain's triangles, three vertices each. Owned by the map; `count` receives the number
// of vertices.
const float *avoidant_map_positions(const AvoidantMap *map, size_t *count);  // 3 a vertex
const float *avoidant_map_normals(const AvoidantMap *map, size_t *count);    // 3 a vertex
const uint32_t *avoidant_map_cell_indices(const AvoidantMap *map, size_t *count);
const float *avoidant_map_heights(const AvoidantMap *map, size_t *count);

#endif
