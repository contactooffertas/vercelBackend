"use strict";
function currentGallery(product = {}) {
  product = product || {};
  const urls = [...new Set([product.image || product.imageUrl || product.photo || product.thumbnail, ...(product.images || [])].filter(Boolean))].slice(0, 3);
  return urls.map(url => ({url, id: url === product.image ? product.imagePublicId : product.imagePublicIds?.[(product.images || []).indexOf(url)]}));
}
function publicIds(product) {
  return [...new Set([product.imagePublicId, ...(product.imagePublicIds || [])].filter(Boolean))];
}
function invalid(message) { throw Object.assign(new Error(message), {status:400}); }
function planGallery(product, body, files) {
  const existing = currentGallery(product);
  if (body.gallery === undefined) {
    if (!files.length) {
      if (body.removeImage === true || body.removeImage === "true") invalid("El producto debe conservar al menos una imagen.");
      if (!product && !existing.length) invalid("Agregá al menos una imagen.");
      return null;
    }
    // Older clients can replace the cover without losing the remaining photos.
    return files.length === 1 ? [{file:0}, ...existing.slice(1)] : files.map((_, file) => ({file}));
  }
  let order;
  try { order = JSON.parse(body.gallery); } catch { invalid("Orden de imágenes inválido."); }
  if (!Array.isArray(order) || order.length < 1 || order.length > 3) invalid("Seleccioná entre 1 y 3 imágenes.");
  const usedFiles = new Set(), usedUrls = new Set();
  const result = order.map(entry => {
    if (entry && Number.isInteger(entry.file) && entry.file >= 0 && entry.file < files.length && !usedFiles.has(entry.file)) {
      usedFiles.add(entry.file); return {file:entry.file};
    }
    if (entry && typeof entry.url === "string" && !usedUrls.has(entry.url)) {
      const photo = existing.find(photo => photo.url === entry.url);
      if (photo) { usedUrls.add(entry.url); return photo; }
    }
    invalid("Una imagen no pertenece al producto o está repetida.");
  });
  if (usedFiles.size !== files.length) invalid("Hay imágenes sin seleccionar.");
  return result;
}
function galleryFields(gallery) {
  return {image:gallery[0].url, imagePublicId:gallery[0].id || null, images:gallery.map(p=>p.url), imagePublicIds:gallery.map(p=>p.id || null)};
}
module.exports = { currentGallery, publicIds, planGallery, galleryFields };
