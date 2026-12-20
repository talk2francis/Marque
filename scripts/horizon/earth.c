// Procedural earth limb, rendered at full detail. Writes a binary PPM.
// usage: earth W H Rmult limbFrac Lx Ly Lz atm bloom exposure lightsBand starDensity seed out.ppm
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>

static int perm[512];
static const float G[12][3] = {{1,1,0},{-1,1,0},{1,-1,0},{-1,-1,0},{1,0,1},{-1,0,1},{1,0,-1},{-1,0,-1},{0,1,1},{0,-1,1},{0,1,-1},{0,-1,-1}};
static uint32_t rs = 1;
static inline uint32_t rnd(void) { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return rs; }
static inline float frand(void) { return (rnd() & 0xffffff) / 16777216.0f; }
static inline float frand2(uint32_t h) { h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; return (h & 0xffffff) / 16777216.0f; }
static void seedperm(uint32_t s) { rs = s * 2654435761u + 12345u; int p[256]; for (int i = 0; i < 256; i++) p[i] = i; for (int i = 255; i > 0; i--) { int j = rnd() % (i + 1); int t = p[i]; p[i] = p[j]; p[j] = t; } for (int i = 0; i < 512; i++) perm[i] = p[i & 255]; }
static inline float dot3(const float *g, float x, float y, float z) { return g[0] * x + g[1] * y + g[2] * z; }
static float snoise(float xin, float yin, float zin) {
  const float F3 = 1.0f / 3.0f, G3 = 1.0f / 6.0f;
  float s = (xin + yin + zin) * F3; int i = (int)floorf(xin + s), j = (int)floorf(yin + s), k = (int)floorf(zin + s);
  float t = (i + j + k) * G3; float x0 = xin - (i - t), y0 = yin - (j - t), z0 = zin - (k - t);
  int i1, j1, k1, i2, j2, k2;
  if (x0 >= y0) { if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; } else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; } else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; } }
  else { if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; } else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; } else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; } }
  float x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3, x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3, x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
  int ii = i & 255, jj = j & 255, kk = k & 255;
  int g0 = perm[ii + perm[jj + perm[kk]]] % 12, g1 = perm[ii + i1 + perm[jj + j1 + perm[kk + k1]]] % 12, g2 = perm[ii + i2 + perm[jj + j2 + perm[kk + k2]]] % 12, g3 = perm[ii + 1 + perm[jj + 1 + perm[kk + 1]]] % 12;
  float n = 0, tt;
  tt = 0.6f - x0 * x0 - y0 * y0 - z0 * z0; if (tt > 0) { tt *= tt; n += tt * tt * dot3(G[g0], x0, y0, z0); }
  tt = 0.6f - x1 * x1 - y1 * y1 - z1 * z1; if (tt > 0) { tt *= tt; n += tt * tt * dot3(G[g1], x1, y1, z1); }
  tt = 0.6f - x2 * x2 - y2 * y2 - z2 * z2; if (tt > 0) { tt *= tt; n += tt * tt * dot3(G[g2], x2, y2, z2); }
  tt = 0.6f - x3 * x3 - y3 * y3 - z3 * z3; if (tt > 0) { tt *= tt; n += tt * tt * dot3(G[g3], x3, y3, z3); }
  return 32.0f * n;
}
static float fbm(float x, float y, float z, int oct, float lac, float gain) {
  float a = 0.5f, f = 1, s = 0, norm = 0;
  for (int o = 0; o < oct; o++) { s += a * snoise(x * f + o * 7.13f, y * f + o * 3.71f, z * f + o * 5.29f); norm += a; f *= lac; a *= gain; }
  return s / norm;
}
static inline float clampf(float v, float a, float b) { return v < a ? a : v > b ? b : v; }
static inline float smooth(float e0, float e1, float x) { float t = clampf((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }

int main(int argc, char **argv) {
  if (argc < 15) { fprintf(stderr, "args\n"); return 1; }
  int W = atoi(argv[1]), H = atoi(argv[2]);
  float R = W * atof(argv[3]), limbY = H * atof(argv[4]);
  float L[3] = {atof(argv[5]), atof(argv[6]), atof(argv[7])}; float ln = sqrtf(L[0] * L[0] + L[1] * L[1] + L[2] * L[2]); for (int i = 0; i < 3; i++) L[i] /= ln;
  float atm = atof(argv[8]), bloom = atof(argv[9]), expo = atof(argv[10]), band = atof(argv[11]), sdens = atof(argv[12]);
  uint32_t seed = atoi(argv[13]); const char *out = argv[14];
  seedperm(seed);
  float cx = W * 0.5f, cy = limbY + R;
  float sx = L[0], sy = L[1]; float sl = sqrtf(sx * sx + sy * sy); sx /= sl; sy /= sl; // projected sun direction (y up)
  float behind = clampf(-L[2], 0, 1);
  float *img = calloc((size_t)W * H * 3, sizeof(float));
  // tilt the globe so we look at a band with weather
  float ta = 0.85f, ct = cosf(ta), st = sinf(ta), ya = 0.6f, cy2 = cosf(ya), sy2 = sinf(ya);
  #pragma omp parallel for schedule(dynamic, 8)
  for (int py = 0; py < H; py++) {
    for (int px = 0; px < W; px++) {
      float acc[3] = {0, 0, 0};
      float dxc = px + 0.5f - cx, dyc = py + 0.5f - cy; float dist0 = sqrtf(dxc * dxc + dyc * dyc);
      int ss = fabsf(dist0 - R) < 2.0f ? 3 : 1;
      for (int sy_ = 0; sy_ < ss; sy_++) for (int sx_ = 0; sx_ < ss; sx_++) {
        float fx = px + (sx_ + 0.5f) / ss, fy = py + (sy_ + 0.5f) / ss;
        float dx = (fx - cx) / R, dy = -(fy - cy) / R; // y up
        float d2 = dx * dx + dy * dy, d = sqrtf(d2);
        float c[3] = {0, 0, 0};
        if (d < 1) {
          float nx = dx, ny = dy, nz = sqrtf(1 - d2);
          float ndl = nx * L[0] + ny * L[1] + nz * L[2];
          // texture coordinates on a tilted globe
          float X = nx * cy2 + nz * sy2, Z0 = -nx * sy2 + nz * cy2;
          float Y = ny * ct - Z0 * st, Z = ny * st + Z0 * ct;
          float land = fbm(X * 1.7f, Y * 1.7f, Z * 1.7f, 9, 2.05f, 0.52f);
          float lm = smooth(0.06f, 0.11f, land);
          float wx = fbm(X * 2.2f + 11, Y * 2.2f, Z * 2.2f, 4, 2.0f, 0.5f), wy = fbm(X * 2.2f, Y * 2.2f + 23, Z * 2.2f, 4, 2.0f, 0.5f), wz = fbm(X * 2.2f, Y * 2.2f, Z * 2.2f + 37, 4, 2.0f, 0.5f);
          float cl = fbm(X * 3.2f + 1.6f * wx, Y * 7.5f + 1.6f * wy, Z * 3.2f + 1.6f * wz, 10, 2.07f, 0.55f);
          float fine = snoise(X * 420, Y * 900, Z * 420) * 0.5f + snoise(X * 1300, Y * 2400, Z * 1300) * 0.25f;
          float clouds = smooth(0.02f, 0.30f, cl + fine * 0.08f);
          clouds *= 0.82f + 0.18f * smooth(-0.3f, 0.6f, fine);
          float day = clampf(ndl, 0, 1), dayw = smooth(-0.06f, 0.22f, ndl);
          float oc[3] = {0.010f, 0.030f, 0.072f}, la[3] = {0.040f, 0.050f, 0.044f};
          float base[3]; for (int k = 0; k < 3; k++) base[k] = oc[k] * (1 - lm) + la[k] * lm;
          float warm = expf(-powf((ndl - 0.02f) / 0.045f, 2));
          float tw[3] = {1.0f, 0.52f, 0.26f};
          // ocean glint
          float rz = 2 * nz * nz - 1, rx = 2 * nz * nx, ry = 2 * nz * ny; float spec = powf(clampf(rx * L[0] + ry * L[1] + rz * L[2], 0, 1), 160) * (1 - lm) * (1 - clouds);
          for (int k = 0; k < 3; k++) {
            float surf = base[k] * (0.03f + 1.5f * day) + spec * 0.6f;
            float moon = (k == 0 ? 0.55f : k == 1 ? 0.62f : 0.82f) * 0.016f * (1 - dayw);
            float cc = (k == 0 ? 0.93f : k == 1 ? 0.95f : 0.98f) * (dayw * (0.06f + 1.15f * day)) + moon + tw[k] * warm * 0.16f * clouds;
            c[k] = surf * (1 - clouds) + cc * clouds;
          }
          // city lights: crisp points in clusters on land, only on the night side and near the horizon band
          float night = smooth(0.04f, -0.10f, ndl), nearLimb = smooth(band, band * 0.55f, nz);
          if (night * nearLimb * lm > 0.01f) {
            float craw = fbm(X * 55, Y * 55, Z * 55, 4, 2.1f, 0.5f);
            float cluster = smooth(0.12f, 0.42f, craw), core = smooth(0.32f, 0.6f, craw);
            float pt = snoise(X * 2600, Y * 2600, Z * 2600), pt2 = snoise(X * 5200 + 9, Y * 5200, Z * 5200);
            float dots = smooth(0.58f, 0.8f, pt) * (0.45f + 0.55f * smooth(-0.2f, 0.6f, pt2));
            float glow = core * 0.10f * smooth(0.2f, 0.7f, snoise(X * 700, Y * 700, Z * 700) * 0.5f + 0.5f);
            float li = (dots * cluster + glow) * night * nearLimb * lm * (1 - clouds * 0.85f);
            c[0] += li * 1.00f * 0.9f; c[1] += li * 0.70f * 0.9f; c[2] += li * 0.36f * 0.9f;
          }
          // atmospheric haze toward the limb, brighter on the sun side
          float fw = clampf(nx * sx + ny * sy, 0, 1);
          float rim = powf(1 - nz, 5) * atm;
          float hs = 0.15f + 0.85f * smooth(-0.2f, 0.4f, ndl + 0.2f) * (0.4f + 0.6f * fw);
          c[0] = c[0] * (1 - rim * 0.5f) + 0.20f * rim * hs; c[1] = c[1] * (1 - rim * 0.5f) + 0.42f * rim * hs; c[2] = c[2] * (1 - rim * 0.5f) + 0.90f * rim * hs;
        } else {
          float h = (d - 1) * R; // px above the limb
          float ux = dx / d, uy = dy / d, fw = clampf(ux * sx + uy * sy, 0, 1);
          float lit = 0.18f + 1.8f * powf(fw, 5) * behind;
          float g = (expf(-h / (H * 0.006f * atm)) * 0.85f + expf(-h / (H * 0.035f * atm)) * 0.16f) * lit * atm;
          float wm = powf(fw, 28) * behind;
          c[0] += g * (0.22f * (1 - wm) + 1.0f * wm); c[1] += g * (0.50f * (1 - wm) + 0.74f * wm); c[2] += g * (1.0f * (1 - wm) + 0.42f * wm);
          float line = expf(-(h * h) / (2 * 1.1f * 1.1f)) * (0.35f + 1.1f * powf(fw, 3) * behind);
          c[0] += 0.55f * line; c[1] += 0.76f * line; c[2] += 1.0f * line;
        }
        // the sun just behind the limb
        float sunx = cx + sx * R, suny = cy - sy * R; float rr = sqrtf((fx - sunx) * (fx - sunx) + (fy - suny) * (fy - suny));
        float sb = (expf(-rr / (H * 0.0035f)) * 2.2f + expf(-rr / (H * 0.03f)) * 0.16f) * bloom * behind;
        c[0] += sb * 1.0f; c[1] += sb * 0.80f; c[2] += sb * 0.55f;
        for (int k = 0; k < 3; k++) acc[k] += c[k];
      }
      float *o = img + ((size_t)py * W + px) * 3; for (int k = 0; k < 3; k++) o[k] = acc[k] / (ss * ss);
    }
  }
  // stars, crisp, away from the glow
  rs = seed * 7919u + 17u;
  int ns = (int)(W * H / sdens);
  int drawn = 0, flared = 0;
  for (int i = 0; i < ns; i++) {
    int x = rnd() % W, y = rnd() % H; float dx = (x - cx) / R, dy = (y - cy) / R; float h = (sqrtf(dx * dx + dy * dy) - 1) * R;
    if (h < H * 0.05f) continue;
    drawn++;
    float b = (getenv("STARB") ? 0.16f + 0.9f * powf(frand(), 3.0f) : powf(frand(), 5.5f) * 0.9f + 0.05f); float t = frand();
    float col[3] = {0.85f + 0.15f * t, 0.88f + 0.06f * t, 1.0f - 0.18f * t};
    int sz = 1; if (getenv("STARB")) { float q = frand(); sz = q < 0.03f ? 4 : q < 0.14f ? 3 : 2; if (sz == 4) b = 0.75f + 0.25f * frand(); }
    if (x > W - 6 || y > H - 6) sz = 1;
    for (int dy = 0; dy < sz; dy++) for (int dx = 0; dx < sz; dx++) { float e = (sz >= 3 && (dx == 0 || dx == sz - 1) && (dy == 0 || dy == sz - 1)) ? 0.35f : 1.0f; float *o = img + ((size_t)(y + dy) * W + x + dx) * 3; for (int k = 0; k < 3; k++) o[k] += col[k] * b * e; }
    // Flares (Francis, 20 Dec 2026): about 1 in 100 stars, picked by a hash of the star's index so the rest of the
    // field stays exactly as drawn; a faint four-point cross, as if that star were nearer. Minimal on purpose.
    uint32_t hh = (uint32_t)i * 2654435761u ^ (seed * 40503u); hh ^= hh >> 15; hh *= 2246822519u; hh ^= hh >> 13;
    if (getenv("FLARES") && (hh & 0xffffu) < 655u && x > 40 && y > 40 && x < W - 40 && y < H - 40) {
      float fb = 0.85f + 0.15f * frand2(hh); int cxs = x + sz / 2, cys = y + sz / 2;
      for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) { float e = (dx && dy) ? 0.25f : (dx || dy) ? 0.55f : 1.0f; float *o = img + ((size_t)(cys + dy) * W + cxs + dx) * 3; for (int k = 0; k < 3; k++) o[k] += col[k] * fb * e; }
      for (int r = 2; r <= 22; r++) { float f = 0.30f * expf(-(r - 2) / 6.0f);
        int pts[4][2] = {{cxs + r, cys}, {cxs - r, cys}, {cxs, cys + r}, {cxs, cys - r}};
        for (int q = 0; q < 4; q++) { float *o = img + ((size_t)pts[q][1] * W + pts[q][0]) * 3; for (int k = 0; k < 3; k++) o[k] += col[k] * f; } }
      for (int dy = -5; dy <= 5; dy++) for (int dx = -5; dx <= 5; dx++) { float d2 = dx * dx + dy * dy; if (d2 > 25) continue; float f = 0.05f * expf(-d2 / 8.0f); float *o = img + ((size_t)(cys + dy) * W + cxs + dx) * 3; for (int k = 0; k < 3; k++) o[k] += col[k] * f; }
      flared++; if (getenv("COUNT")) fprintf(stderr, "flare %d %d\n", cxs, cys); continue;
    }
    if (sz == 4 && x > 4 && y > 4) { for (int r = -4; r <= 7; r++) { float f = 0.16f * expf(-fabsf(r - 1.5f) * 0.45f); float *p1 = img + ((size_t)(y + 1) * W + x + r) * 3, *p2 = img + ((size_t)(y + r) * W + x + 1) * 3; for (int k = 0; k < 3; k++) { p1[k] += col[k] * f; p2[k] += col[k] * f; } } }
    if (b > (getenv("STARB") ? 0.62f : 0.5f) && x > 0 && y > 0 && x < W - 1 && y < H - 1) { int nb[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}}; for (int q = 0; q < 4; q++) { float *p = img + ((size_t)(y + nb[q][1]) * W + x + nb[q][0]) * 3; for (int k = 0; k < 3; k++) p[k] += col[k] * b * 0.28f; } }
  }
  if (getenv("COUNT")) fprintf(stderr, "stars %d flares %d\n", drawn, flared);
  FILE *f = fopen(out, "wb"); fprintf(f, "P6\n%d %d\n255\n", W, H);
  unsigned char *row = malloc(W * 3);
  for (int y = 0; y < H; y++) {
    for (int x = 0; x < W; x++) for (int k = 0; k < 3; k++) {
      float v = img[((size_t)y * W + x) * 3 + k]; v = 1 - expf(-v * expo); v = powf(clampf(v, 0, 1), 1 / 1.08f);
      v = v * 255 + (frand() - 0.5f); row[x * 3 + k] = (unsigned char)clampf(v + 0.5f, 0, 255);
    }
    fwrite(row, 1, W * 3, f);
  }
  fclose(f); return 0;
}
