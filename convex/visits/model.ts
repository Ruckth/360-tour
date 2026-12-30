/**
 * Visits-owned plain helpers; no RPC registrations. Visits uses services, bookings and pos through their
 * models. Their models never import this one (import cycles); their endpoint files may, for the gates.
 */
export { refuseCustomer, requireCustomerSubject, type CustomerSubject } from './private/customerSubject';
export { prepareCareMerge } from './private/merge';
export { heldRecords } from './private/held';
export { afterRelink, relinkState, toldRule } from './private/relink';
export { handleCustomerFileGet, handleCustomerFileUpload } from './private/fileHttp';
export { keepBookingChoices } from './private/care';
export { ERASED_NAME } from './private/erasure/identity';
export { calendarGate, recordStart } from './private/gate';
export { isAirportRide, stayRideRows } from './private/stayRide';
