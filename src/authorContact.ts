export const contact = {
  whatsapp: '593989200977',
  email: 'Jairalsuarez@outlook.com',
  location: 'Buena Fe, Los Ríos, Ecuador',
}

const message = 'Hola Jair, vi tu página web y me gustaría conocer más sobre tus servicios de desarrollo web.'
export const whatsappUrl = 'https://wa.me/' + contact.whatsapp + '?text=' + encodeURIComponent(message)
export const emailUrl = 'mailto:' + contact.email + '?subject=' + encodeURIComponent('Consulta sobre desarrollo web') + '&body=' + encodeURIComponent(message)

export const couponWhatsAppUrl = (code: string) => 'https://wa.me/' + contact.whatsapp + '?text='
  + encodeURIComponent('Hola Jair, activé el cupón ' + code + ' y quisiera conversar sobre mi proyecto web.')
