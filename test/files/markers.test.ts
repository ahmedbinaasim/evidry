import { describe, expect, it } from 'vitest';
import { addMarker, markerLine, readMarkers } from '../../src/files/markers.js';

const TS = `import { it } from 'vitest';

// evidry: CHK-1
it('caps a discount', () => {});

  // evidry: CHK-2, CHK-3
  it.only("two rules", () => {});

// evidry: records current behaviour
it(\`records\`, () => {});

// EVIDRY:   chk-9
it('lower case is not an ID', () => {});

// evidry: CHK-4
// another comment
it.each([1, 2])('each %i', () => {});

// evidry: CHK-5
const notATest = 1;
`;

const PY = `# evidry: CHK-1
def test_caps():
    pass

# evidry: CHK-2
@pytest.mark.parametrize("n", [1])
async def test_decorated(n):
    pass

    # evidry: records current behaviour
    def test_nested():
        pass
`;

describe('reading markers', () => {
  it('finds each marker and the test below it, in TypeScript', () => {
    const { markers, problems } = readMarkers(TS, '//');
    expect(markers.map((m) => [m.content, m.test?.name])).toEqual([
      [{ rules: ['CHK-1'] }, 'caps a discount'],
      [{ rules: ['CHK-2', 'CHK-3'] }, 'two rules'],
      [{ records: true }, 'records'],
      [{ rules: ['CHK-4'] }, 'each %i'],
      [{ rules: ['CHK-5'] }, undefined],
    ]);
    expect(problems).toEqual(['line 12: "chk-9" is not rule IDs or "records current behaviour"']);
    expect(markers[0]!.line).toBe(2);
    expect(markers[0]!.test).toEqual({ line: 3, name: 'caps a discount' });
  });

  it('finds each marker and the test below it, in Python, past decorators', () => {
    const { markers, problems } = readMarkers(PY, '#');
    expect(problems).toEqual([]);
    expect(markers.map((m) => [m.content, m.test?.name])).toEqual([
      [{ rules: ['CHK-1'] }, 'test_caps'],
      [{ rules: ['CHK-2'] }, 'test_decorated'],
      [{ records: true }, 'test_nested'],
    ]);
  });

  it('ignores the other language’s comments', () => {
    expect(readMarkers('# evidry: CHK-1\nit("x", () => {})', '//').markers).toEqual([]);
    expect(readMarkers('// evidry: CHK-1\ndef test_x(): pass', '#').markers).toEqual([]);
  });
});

describe('writing markers', () => {
  it('writes the line as the spec shows it', () => {
    expect(markerLine({ rules: ['CHK-1'] }, '//')).toBe('// evidry: CHK-1');
    expect(markerLine({ rules: ['CHK-1', 'CHK-2'] }, '#', '    ')).toBe('    # evidry: CHK-1, CHK-2');
    expect(markerLine({ records: true }, '//')).toBe('// evidry: records current behaviour');
    expect(() => markerLine({ rules: [] }, '//')).toThrow(/needs rule IDs/);
    expect(() => markerLine({ rules: ['nope'] }, '//')).toThrow(/needs rule IDs/);
  });

  it('adds a marker above a test with its indentation, and reads it back', () => {
    const text = '\tdescribe("a", () => {\r\n\t\tit("b", () => {});\r\n\t});\r\n';
    const after = addMarker(text, 1, { rules: ['CHK-1'] }, '//');
    expect(after).toBe('\tdescribe("a", () => {\r\n\t\t// evidry: CHK-1\r\n\t\tit("b", () => {});\r\n\t});\r\n');
    expect(readMarkers(after, '//').markers[0]!.test?.name).toBe('b');
  });

  it('refuses a line that is not in the file', () => {
    expect(() => addMarker('a\n', 5, { records: true }, '#')).toThrow(/no line 6/);
  });
});
