import type { StayCopy } from './types';

export const es: StayCopy = {
	next: 'Te escribiremos de nuevo antes de tu llegada.',
	pay: { subject: 'Pago de tu estancia en {villa}', title: 'Pago antes de tu llegada', lead: 'Quedan {amount} por pagar de tu estancia en {villa}.', button: 'Pagar en línea' },
	trip: { subject: 'Antes de tu viaje a {villa}', title: 'Antes de tu viaje', lead: 'Tu estancia en {villa} empieza el {date}.' },
	arrive: { subject: 'Tu llegada a {villa}', title: 'Te damos la bienvenida', lead: 'Todo está listo para recibirte en {villa}.', address: 'Dirección', contact: 'Contacto' },
	leave: { subject: 'Tu salida de {villa}', title: 'Antes de irte', lead: 'La hora límite de salida es las {time} del {date}.', late: 'Tu reserva directa incluye salida tardía gratuita hasta las {time}.' },
	checkIn: 'Puedes entrar a partir de las {time} del {date}.',
	card: { text: '¿Vienes del extranjero? Rellena la tarjeta digital de llegada a Tailandia (TDAC). Es gratis. Hazlo en los 3 días anteriores a tu aterrizaje en Tailandia.', button: 'Abrir la tarjeta de llegada' },
	flight: {
		ride: 'Tu traslado desde el aeropuerto está reservado. ¿Cuál es tu número de vuelo y a qué hora aterrizas? Responde a este correo para que lo sepa tu conductor.',
		pickup: 'Tu estancia incluye la recogida gratis en el aeropuerto. ¿La quieres? Responde con tu número de vuelo y la hora de aterrizaje, y la organizamos.',
	},
};
