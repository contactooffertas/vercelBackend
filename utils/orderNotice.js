// Se invoca después de guardar el cambio. Un fallo de push no revierte el pedido.
const events = {
  created: ['Nueva compra','Recibiste un pedido. Revisá los productos y coordiná la entrega.',true],
  accepted: ['Pedido aceptado','El negocio aceptó tu pedido.'],
  paid: ['Pago confirmado','El negocio confirmó el pago de tu pedido.'],
  verifying: ['Pago informado','El comprador informó un pago. Verificá la acreditación antes de despachar.',true],
  shipped: ['Pedido despachado','El negocio despachó tu pedido. Confirmá la entrega cuando lo recibas.'],
  delivered: ['Entrega confirmada','El comprador confirmó que recibió el pedido.',true],
  returned: ['Pedido devuelto','El comprador registró una devolución.',true],
  rejected: ['Revisá el pago','El negocio indicó que el pago no se acreditó.'],
  refund: ['Solicitud de devolución','El comprador solicitó un reintegro.',true],
  refunded: ['Reintegro informado','El negocio registró la devolución del pago.']
};
module.exports=async function notifyOrder(order,event){
  try{
    const [title,body,seller]=events[event];
    const recipient=seller
      ? order.businessId && (await require('../models/businessModel').findById(order.businessId).select('owner').lean())?.owner
      : order.user;
    if(!recipient)return false;
    const result=await require('../routes/pushRoute').notifyUsers([String(recipient)],{
      title,body,url:seller?'/ordenes':'/panel?tab=purchases',type:'order',
      tag:'order-'+order._id+'-'+event
    });
    return result.totalDelivered>0;
  }catch(err){console.error('[order notice]',event,err.code||err.name);return false}
};
