export const contact = {
  whatsapp: '593989200977',
  email: 'Jairalsuarez@outlook.com',
  location: 'Buena Fe, Los Ríos, Ecuador',
}

const message = 'Hola Jair, vi tu página web y me gustaría conocer más sobre tus servicios de desarrollo web.'
export const whatsappUrl = 'https://wa.me/' + contact.whatsapp + '?text=' + encodeURIComponent(message)
export const emailUrl = 'mailto:' + contact.email + '?subject=' + encodeURIComponent('Consulta sobre desarrollo web') + '&body=' + encodeURIComponent(message)

const christmasCode = 'NAVIDAD-JAIR'
export const christmasOffer = {
  code: christmasCode,
  url: 'https://wa.me/' + contact.whatsapp + '?text=' + encodeURIComponent('Hola Jair, te comparto mi cupón ' + christmasCode + '. Me interesa la oferta navideña para mi proyecto web.'),
}
