const { daysBetween } = require('./dates');

function checkGuests(guests, room) {
  if (!Number.isInteger(guests) || guests < 1 || guests > room.capacity + 1) {
    throw new RangeError('invalid number of guests');
  }
}

function nights(checkIn, checkOut) {
  const count = daysBetween(checkIn, checkOut);
  if (count < 1) throw new RangeError('check-out must be after check-in');
  return count;
}

function price(room, checkIn, checkOut) {
  const count = nights(checkIn, checkOut);
  const full = room.rate * count;
  return count > 7 ? Math.round(full * 0.9) : full;
}

function isFree(bookings, checkIn, checkOut) {
  return bookings.every((other) => checkOut <= other.checkIn || checkIn >= other.checkOut);
}

function reference() {
  return Math.random().toString(36).slice(2, 8).padEnd(6, '0').toUpperCase();
}

function book(room, bookings, { guests, checkIn, checkOut }) {
  checkGuests(guests, room);
  const total = price(room, checkIn, checkOut);
  if (!isFree(bookings, checkIn, checkOut)) throw new Error('already booked');
  return { guests, checkIn, checkOut, total, reference: reference() };
}

function cancellationFee(room, booking, today) {
  return daysBetween(today, booking.checkIn) >= 7 ? 0 : room.rate;
}

function label(room) {
  return `${room.name} (${room.capacity})`;
}

function queuePosition() {
  return Math.floor(Math.random() * 1000);
}

module.exports = { book, price, cancellationFee, label, queuePosition };
