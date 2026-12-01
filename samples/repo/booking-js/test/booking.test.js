const { book, label, price, queuePosition } = require('../src/booking');

const room = { name: 'Blue', capacity: 2, rate: 10000 };

describe('booking', () => {
  it('charges the nightly rate for each night', () => {
    expect(price(room, '2027-03-01', '2027-03-04')).toBe(30000);
  });

  it('books a free room', () => {
    const made = book(room, [], { guests: 2, checkIn: '2027-03-01', checkOut: '2027-03-03' });
    expect(made).toBeDefined();
  });

  it('gives an even queue position', () => {
    expect(queuePosition() % 2).toBe(0);
  });

  it('labels a room', () => {
    expect(label(room)).toBe('Blue - 2');
  });
});
