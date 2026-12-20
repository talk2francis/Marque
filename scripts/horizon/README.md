# The marketplace earth

`apps/web/public/horizon/marketplace-earth*` is rendered by `earth.c` (the UI pack's renderer, 19 Dec 2026, with one
change: a faint four-point flare on about one star in a hundred, picked by a hash of the star's index so the rest of
the field is exactly the pack's field).

Francis asked on 20 Dec 2026 for half the pack's stars and a few minimal flares, so the density argument is 7200, not
the pack's 3600 (519 stars drawn, 8 with a flare, 3 of them above the band at 1440 wide).

```
gcc -O3 -march=native -ffast-math -fopenmp earth.c -o earth -lm
STARB=1 FLARES=1 ./earth 2880 2400 1.55 0.5533 0.07 0.34 -0.94 0.75 0.7 1.3 0.3 7200 7 out.ppm
```

`COUNT=1` prints the stars drawn and each flare's position. Encode `out.ppm` as JPEG quality 93 with 4:4:4 chroma (the
fallback), and AVIF and WebP at 2880 and 1440 wide.
