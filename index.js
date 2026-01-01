const express = require('express');
const multer  = require('multer');
const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const axios   = require('axios');
const { extractPalette } = require('./PaletteExtractor');

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure cache directory exists
const CACHE_DIR = path.join(__dirname, 'cache');
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR);
}
// Ensure uploads directory exists (if using disk storage for uploads)
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR);
}

// Use JSON parser middleware (for URL submissions)
app.use(express.json());

// Set up Multer for file uploads (memory storage)
const upload = multer({ storage: multer.memoryStorage() });

// Serve static files from cache directory (for swatch images)
app.use('/swatches', express.static(CACHE_DIR));

// POST /palette/upload - Handle image file uploads
app.post('/palette/upload', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file uploaded.' });
    }
    const imageBuffer = req.file.buffer;
    // Generate a hash for this image's content
    const hash = crypto.createHash('md5').update(imageBuffer).digest('hex');

    // Check cache: if we have processed this image before
    const jsonCachePath = path.join(CACHE_DIR, `${hash}.json`);
    const swatchCachePath = path.join(CACHE_DIR, `${hash}.png`);
    if (fs.existsSync(jsonCachePath) && fs.existsSync(swatchCachePath)) {
      // Return cached result
      const cachedData = JSON.parse(fs.readFileSync(jsonCachePath, 'utf-8'));
      return res.json(cachedData);
    }

    // Not cached: extract palette and swatch
    const { palette, swatchBuffer } = await extractPalette(imageBuffer);

    // Build response JSON
    const responseData = {
      palette: palette, 
      swatchUrl: `/swatches/${hash}.png`   // path to retrieve the swatch image
    };

    // Save JSON result and swatch image to cache
    fs.writeFileSync(jsonCachePath, JSON.stringify(responseData, null, 2));
    fs.writeFileSync(swatchCachePath, swatchBuffer);

    return res.json(responseData);
  } catch (err) {
    console.error('Error processing image upload:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /palette/url - Handle image URL submissions
app.post('/palette/url', async (req, res) => {
  try {
    const imageUrl = req.body.imageUrl;
    if (!imageUrl) {
      return res.status(400).json({ error: 'No imageUrl provided.' });
    }
    // Use URL string as cache key (assuming the same URL yields same image)
    const hash = crypto.createHash('md5').update(imageUrl).digest('hex');

    // Check cache
    const jsonCachePath = path.join(CACHE_DIR, `${hash}.json`);
    const swatchCachePath = path.join(CACHE_DIR, `${hash}.png`);
    if (fs.existsSync(jsonCachePath) && fs.existsSync(swatchCachePath)) {
      const cachedData = JSON.parse(fs.readFileSync(jsonCachePath, 'utf-8'));
      return res.json(cachedData);
    }

    // Fetch the image from the remote URL
    const response = await axios.get(imageUrl, { responseType: 'arraybuffer' });
    const imageBuffer = Buffer.from(response.data, 'binary');

    // Process image to extract palette
    const { palette, swatchBuffer } = await extractPalette(imageBuffer);

    // Build response and cache it
    const responseData = {
      palette: palette,
      swatchUrl: `/swatches/${hash}.png`
    };
    fs.writeFileSync(jsonCachePath, JSON.stringify(responseData, null, 2));
    fs.writeFileSync(swatchCachePath, swatchBuffer);

    return res.json(responseData);
  } catch (err) {
    console.error('Error processing image URL:', err);
    res.status(500).json({ error: 'Failed to process image from URL.' });
  }
});

// Start the server
app.listen(PORT, () => {
  console.log(`Palette API microservice is running on port ${PORT}`);
});