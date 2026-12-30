import type { AppointmentCopy, StayCopy } from './types';

export const es: StayCopy = {
	next: 'Te escribiremos de nuevo antes de tu llegada.',
	pay: { subject: 'Pago de tu estancia en {villa}', title: 'Pago antes de tu llegada', lead: 'Quedan {amount} por pagar de tu estancia en {villa}.', button: 'Pagar en línea' },
	trip: { subject: 'Antes de tu viaje a {villa}', title: 'Antes de tu viaje', lead: 'Tu estancia en {villa} empieza el {date}.' },
	arrive: { subject: 'Tu llegada a {villa}', title: 'Te damos la bienvenida', lead: 'Todo está listo para recibirte en {villa}.', address: 'Dirección', contact: 'Contacto' },
	leave: { subject: 'Tu salida de {villa}', title: 'Antes de irte', lead: 'La hora límite de salida es las {time} del {date}.', late: 'Tu reserva directa incluye salida tardía gratuita hasta las {time}.' },
	receipt: { subject: 'Tu pago de {villa}', title: 'Tu pago', lead: 'Así están ahora los importes de tu estancia en {villa}.' },
	money: { paid: 'Pagado', left: 'Pendiente de pago', refunded: 'Reembolsado', kept: 'Retenido' },
	checkIn: 'Puedes entrar a partir de las {time} del {date}.',
	card: { text: '¿Vienes del extranjero? Rellena la tarjeta digital de llegada a Tailandia (TDAC). Es gratis. Hazlo en los 3 días anteriores a tu aterrizaje en Tailandia.', button: 'Abrir la tarjeta de llegada' },
	flight: {
		ride: 'Tu traslado desde el aeropuerto está reservado. ¿Cuál es tu número de vuelo y a qué hora aterrizas? Responde a este correo para que lo sepa tu conductor.',
		pickup: 'Tu estancia incluye la recogida gratis en el aeropuerto. ¿La quieres? Responde con tu número de vuelo y la hora de aterrizaje, y la organizamos.',
	},
	changed: { dates: 'Nuevas fechas: {checkIn} – {checkOut} (antes {wasIn} – {wasOut}).', villa: 'Nueva villa: {villa} (antes {was}).', total: 'Total {total}, antes {was}.', time: 'Nueva hora: {now} (antes {was}).', therapist: 'Nuevo terapeuta: {now} (antes: {was})' },
	reference: 'Referencia de la reserva',
	directions: 'Cómo llegar',
	chat: { afterStay: '¿Qué tal fue tu estancia? Cuéntanoslo aquí en este chat, también si algo no fue bien.', afterVisit: '¿Cómo te sientes hoy? Cuéntanoslo aquí en este chat, también si algo no fue bien.', help: '¿Preguntas? Envíalas aquí en este chat.' },
	chatFlight: {
		ride: 'Tu traslado desde el aeropuerto está reservado. ¿Cuál es tu número de vuelo y a qué hora aterrizas? Envíalo aquí, en este chat, para que lo sepa tu conductor.',
		pickup: 'Tu estancia incluye la recogida gratis en el aeropuerto. ¿La quieres? Envía aquí, en este chat, tu número de vuelo y la hora de aterrizaje, y la organizamos.',
		ask: '¿Cuál es su número de vuelo y a qué hora aterriza? Envíelo aquí, en este chat, para que su conductor lo sepa.',
	},
};

export const esAppointments: AppointmentCopy = {
	one: {
		booked: { subject: 'Su cita del {date} está reservada', title: 'Cita reservada', lead: 'Se la hemos reservado.' },
		remind: { subject: 'Recordatorio: su cita del {date}', title: 'Recordatorio', lead: 'Le recordamos su cita. ¿Necesita cambiarla? Responda a este correo.' },
		thanks: { subject: 'Gracias por su visita', title: 'Gracias', lead: 'Gracias por su visita. ¿Cómo se siente hoy?' },
		moved: { subject: 'Su cita ha cambiado', title: 'Cita modificada', lead: 'Estos son los nuevos datos.' },
		dropped: { subject: 'Su cita del {date} está cancelada', title: 'Cita cancelada', lead: 'Esta cita está cancelada. Responda a este correo si desea otro horario.' },
	},
	many: {
		booked: { subject: 'Sus citas del {date} están reservadas', title: 'Citas reservadas', lead: 'Se las hemos reservado.' },
		remind: { subject: 'Recordatorio: sus citas del {date}', title: 'Recordatorio', lead: 'Le recordamos sus citas. ¿Necesita cambiar alguna? Responda a este correo.' },
		thanks: { subject: 'Gracias por su visita', title: 'Gracias', lead: 'Gracias por su visita. ¿Cómo se siente hoy?' },
		moved: { subject: 'Sus citas han cambiado', title: 'Citas modificadas', lead: 'Estos son los nuevos datos.' },
		dropped: { subject: 'Sus citas del {date} están canceladas', title: 'Citas canceladas', lead: 'Estas citas están canceladas. Responda a este correo si desea otros horarios.' },
	},
	ride: {
		booked: { subject: 'Su recogida del {date} está reservada', title: 'Recogida reservada', lead: 'Hemos reservado su recogida.' },
		remind: { subject: 'Recordatorio: su recogida del {date}', title: 'Recordatorio', lead: 'Le recordamos su recogida. ¿Necesita cambiarla? Responda a este correo.' },
		moved: { subject: 'Su recogida ha cambiado', title: 'Recogida modificada', lead: 'Estos son los nuevos datos de su recogida.' },
		dropped: { subject: 'Su recogida del {date} está cancelada', title: 'Recogida cancelada', lead: 'Esta recogida está cancelada. Responda a este correo si desea otro horario.' },
	},
	words: {
		service: 'Servicio',
		pickup: 'Recogida',
		day: 'Día',
		time: 'Hora',
		clock: '{time}',
		soonHour: 'Hoy a las {time}, dentro de 1 hora',
		soonHours: 'Hoy a las {time}, dentro de {n} horas',
		resortTime: '{time} (hora de Koh Samui)',
		length: 'Duración',
		minutes: '{n} min',
		extras: 'Extras',
		therapist: 'Con',
		price: 'Precio',
		where: 'Lugar',
		flight: 'Vuelo',
		askFlight: '¿Cuál es su número de vuelo y a qué hora aterriza? Responda a este correo para que su conductor lo sepa.',
	},
};
