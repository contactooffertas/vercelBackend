// An explicit state makes retries idempotent. Never alter stock, price or moderation.
async function changePause(Product, Business, owner, id, paused) {
  const valid = value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
  if (!valid(id) || !valid(owner) || typeof paused !== 'boolean') {
    return {status:400, message:'Datos de publicación inválidos.'};
  }
  const business = await Business.findOne({owner}).select('_id').lean();
  const product = business && await Product.findOneAndUpdate(
    {_id:id, user:owner, businessId:business._id,promoReservation:{$exists:false}},
    {$set:{paused},$inc:{__v:1}},
    {new:true,projection:{_id:1,paused:1}}
  );
  if (!product) return {status:404,message:'Solo quien creó el producto puede cambiar su pausa.'};
  return {status:200, paused:product.paused};
}
module.exports = changePause;

