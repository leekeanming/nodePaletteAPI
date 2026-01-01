const sharp = require('sharp');

/**
 * Extract dominant color palette from an image buffer.
 * @param {Buffer} imageBuffer - The input image data.
 * @param {number} k - Number of colors in the palette.
 * @returns {Promise<{ palette: Array<{hex: string, rgb: [number, number, number]}>, swatchBuffer: Buffer }>}
 */
async function extractPalette(imageBuffer, k = 5) {
  // Step 1: Load image with Sharp and resize for manageable pixel count
  const sharpImg = sharp(imageBuffer).resize({
    width: 100,   // resize to at most 100px in width or height (preserve aspect ratio)
    height: 100,
    fit: 'inside',    // fit image within 100x100, without distorting
    withoutEnlargement: true  // don't upscale small images
  }).toColorspace('srgb');     // ensure image is in sRGB color space (3 channels)

  // Step 2: Get raw pixel data from the image
  const { data, info } = await sharpImg.raw().toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const channels = info.channels;  // number of channels (should be 3 for RGB)
  const pixelCount = width * height;

  // If image has an alpha channel (channels == 4), ignore the alpha for clustering
  // (Sharp's toColorspace('srgb') should give 3 channels for most images, flattening any alpha.)
  // We'll proceed assuming 3 channels (RGB). If channels is 4, we can skip every 4th byte.

  // Step 3: Initialize K random centroids from the pixels
  let centroids = [];
  const usedIndexes = new Set();
  while (centroids.length < k) {
    const idx = Math.floor(Math.random() * pixelCount);
    if (usedIndexes.has(idx)) continue;
    usedIndexes.add(idx);
    const offset = idx * channels;
    centroids.push({
      r: data[offset],
      g: data[offset + 1],
      b: data[offset + 2]
    });
  }

  // Helper: distance squared between two color points (no need for sqrt for comparison)
  const distSq = (c1, c2) => {
    const dr = c1.r - c2.r;
    const dg = c1.g - c2.g;
    const db = c1.b - c2.b;
    return dr*dr + dg*dg + db*db;
  };

  let clusters;
  const maxIterations = 10;
  for (let iter = 0; iter < maxIterations; iter++) {
    // Step 4: Assign each pixel to the nearest centroid
    clusters = Array.from({ length: k }, () => ({ sumR: 0, sumG: 0, sumB: 0, count: 0 }));
    // iterate over pixels:
    for (let i = 0; i < pixelCount; i++) {
      const offset = i * channels;
      const pixel = { r: data[offset], g: data[offset+1], b: data[offset+2] };
      // find nearest centroid
      let minDist = Infinity;
      let closest = 0;
      for (let ci = 0; ci < k; ci++) {
        const d = distSq(pixel, centroids[ci]);
        if (d < minDist) {
          minDist = d;
          closest = ci;
        }
      }
      // add pixel to that cluster sum
      clusters[closest].sumR += pixel.r;
      clusters[closest].sumG += pixel.g;
      clusters[closest].sumB += pixel.b;
      clusters[closest].count += 1;
    }

    // Step 5: Recompute centroids as the mean of each cluster
    let converged = true;
    for (let ci = 0; ci < k; ci++) {
      if (clusters[ci].count === 0) {
        // If a cluster got no pixels, reinitialize that centroid to a random pixel to avoid stagnation
        const randIdx = Math.floor(Math.random() * pixelCount);
        const randOffset = randIdx * channels;
        centroids[ci] = {
          r: data[randOffset],
          g: data[randOffset + 1],
          b: data[randOffset + 2]
        };
        converged = false;
        continue;
      }
      const newR = clusters[ci].sumR / clusters[ci].count;
      const newG = clusters[ci].sumG / clusters[ci].count;
      const newB = clusters[ci].sumB / clusters[ci].count;
      // Check if centroids changed significantly
      const oldCentroid = centroids[ci];
      if (Math.abs(oldCentroid.r - newR) > 1 || Math.abs(oldCentroid.g - newG) > 1 || Math.abs(oldCentroid.b - newB) > 1) {
        converged = false;
      }
      // update centroid to new mean
      centroids[ci] = { r: newR, g: newG, b: newB };
    }

    if (converged) break; // centroids stabilized, stop early
  }

  // Step 6: Prepare the palette output
  // Round the centroid values to integers and convert to hex strings
  let palette = centroids.map(c => {
    // Round RGB to nearest integer
    const r = Math.round(c.r);
    const g = Math.round(c.g);
    const b = Math.round(c.b);
    // Clamp values between 0-255 just in case (due to rounding)
    const clamp = v => Math.max(0, Math.min(255, v));
    const R = clamp(r), G = clamp(g), B = clamp(b);
    const hex = '#' + R.toString(16).padStart(2, '0') 
                    + G.toString(16).padStart(2, '0') 
                    + B.toString(16).padStart(2, '0');
    return { hex: hex.toUpperCase(), rgb: [R, G, B] };
  });

  // Optionally, sort the palette by frequency (largest cluster first)
  // We can use clusters.count from the last iteration as an indicator of size.
  palette = palette.map((color, i) => ({ ...color, _count: clusters[i].count }));
  palette.sort((a, b) => b._count - a._count);
  palette.forEach(c => delete c._count);  // remove the temporary count property

  // Step 7: Generate a PNG swatch of the palette
  const swatchHeight = 20;
  const swatchWidth = 20 * palette.length;
  // Create a blank image with the first color as background
  let swatchImage = sharp({
    create: {
      width: swatchWidth,
      height: swatchHeight,
      channels: 3,
      background: { r: palette[0].rgb[0], g: palette[0].rgb[1], b: palette[0].rgb[2] }
    }
  });
  // Compose the rest of the colors as vertical bars
  let xOffset = 0;
  const composites = [];
  palette.forEach((color, idx) => {
    if (idx === 0) {
      // first color already used as background
      xOffset += 20;
    } else {
      const { r, g, b } = { r: color.rgb[0], g: color.rgb[1], b: color.rgb[2] };
      composites.push({
        input: Buffer.from(
          // Create a small solid image for this color
          new Uint8Array(Array(20 * swatchHeight * 3).fill().map((_, i) => {
            // Fill a 20px * swatchHeight area with (r,g,b)
            const channel = i % 3;
            if (channel === 0) return r;
            if (channel === 1) return g;
            if (channel === 2) return b;
          }))
        ), 
        raw: { width: 20, height: swatchHeight, channels: 3 },
        top: 0,
        left: xOffset
      });
      xOffset += 20;
    }
  });
  if (composites.length > 0) {
    swatchImage = swatchImage.composite(composites);
  }
  const swatchBuffer = await swatchImage.png().toBuffer();

  return { palette, swatchBuffer };
}

module.exports = { extractPalette };