// Proves what booking-js.yaml claims. Copied into a copy of the project to run; never part of it.
const { book, price, cancellationFee } = require('../src/booking');

const room = { name: 'Blue', capacity: 2, rate: 10000 };
const stay = (checkIn, checkOut, guests = 1) => ({ guests, checkIn, checkOut });

test('guests', () => {
  for (const guests of [0, 3]) {
    expect(() => book(room, [], stay('2027-03-01', '2027-03-02', guests))).toThrow();
  }
});

test('dates', () => {
  expect(() => price(room, '2027-03-02', '2027-03-02')).toThrow();
  expect(() => price(room, '2027-03-03', '2027-03-02')).toThrow();
});

test('no-double-booking', () => {
  const taken = [stay('2027-03-05', '2027-03-08')];
  expect(() => book(room, taken, stay('2027-03-07', '2027-03-09'))).toThrow();
  expect(() => book(room, taken, stay('2027-03-08', '2027-03-09'))).not.toThrow();
  expect(() => book(room, taken, stay('2027-03-04', '2027-03-05'))).not.toThrow();
});

test('price', () => {
  expect(price(room, '2027-03-01', '2027-03-04')).toBe(30000);
});

test('long-stay', () => {
  expect(price(room, '2027-03-01', '2027-03-08')).toBe(63000);
});

test('cancellation', () => {
  const booking = stay('2027-03-10', '2027-03-12');
  expect(cancellationFee(room, booking, '2027-03-03')).toBe(0);
  expect(cancellationFee(room, booking, '2027-03-04')).toBe(10000);
});
