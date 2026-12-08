// The XML of a workbook's parts, read as it arrives a piece at a time: just enough XML for what spreadsheet programs
// write. A document type is refused, so a file can never define an entity (no entity expansion of any size); only the
// five named entities and numeric ones are read. What is held between pieces is at most one unfinished tag, comment
// or entity, each bounded, so memory does not grow with the file.
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { refuse } from './cells.js';

export type XmlEvent =
  | { t: 'open'; name: string; attrs: Record<string, string>; empty: boolean }   // `empty`: written `<a/>`; no close follows
  | { t: 'close'; name: string }
  | { t: 'text'; text: string };

/** The longest tag, comment or processing instruction read. */
const MOST_TAG = 65_536;
/** The most elements open inside one another; a spreadsheet's parts nest a handful deep. */
const MOST_DEPTH = 256;
/** The longest name, prefix and all, of an element left open: the names open are held, so they are at most 256 x 256 characters together. */
const MOST_NAME = 256;
/** The longest entity, `&#x10FFFF;`, and a little more. */
const MOST_ENTITY = 12;
/** The five named entities; a Map, so a name every object inherits (`constructor`, `__proto__`) is not one of them. */
const NAMED = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);
const CDATA = '<![CDATA[';
const COMMENT = '<!--';

const unreadable = () => refuse(IMPORT_MESSAGES.unreadable);

/** A name without its prefix: `x:row` is `row`. */
const local = (name: string): string => name.slice(name.lastIndexOf(':') + 1);

/** Text with its entities read; an entity not known, or `&` with no `;`, is refused. */
function entities(raw: string): string {
  let at = raw.indexOf('&');
  if (at < 0) return raw;
  let out = '';
  let from = 0;
  while (at >= 0) {
    const semi = raw.indexOf(';', at);
    if (semi < 0 || semi - at > MOST_ENTITY) throw unreadable();
    const name = raw.slice(at + 1, semi);
    let char = NAMED.get(name);
    if (char === undefined) {
      const m = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(name);
      if (!m) throw unreadable();
      const code = m[1] !== undefined ? parseInt(m[1], 16) : Number(m[2]);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw unreadable();
      char = String.fromCodePoint(code);
    }
    out += raw.slice(from, at) + char;
    from = semi + 1;
    at = raw.indexOf('&', from);
  }
  return out + raw.slice(from);
}

/** Line ends as XML reads them: CR LF and CR alone are LF. */
const lineEnds = (raw: string): string => (raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw);

/** What ends a tag, or opens a quoted value inside one. */
const MARKUP_END = /["'>]/g;
/**
 * One attribute, read from exactly where the last one ended (`y`): white space, a name, `=` and a quoted value. The
 * name, the white space and the value take different characters, so a tag is read in time that grows with its length.
 */
const ATTRIBUTE = /\s+([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const NAME = /^[^\s/>"'=]+/;

/** A tag's inside, between `<` and `>`, as an event, with its name as written (prefix and all) for matching its close. */
function tag(body: string): { event: XmlEvent; written: string } {
  if (body.startsWith('/')) {
    const written = body.slice(1).trim();
    if (written === '') throw unreadable();
    return { event: { t: 'close', name: local(written) }, written };
  }
  const empty = body.endsWith('/');
  const inner = empty ? body.slice(0, -1) : body;
  const m = NAME.exec(inner);
  if (!m) throw unreadable();
  // No prototype: an attribute named `__proto__` or `constructor` is the element's own, and no name is inherited.
  const attrs = Object.create(null) as Record<string, string>;
  let at = m[0].length;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const a = ATTRIBUTE.exec(inner);
    if (a === null) break;
    at = ATTRIBUTE.lastIndex;
    const full = a[1] ?? '';
    const key = local(full);
    // A namespace's declaration never takes the place of an attribute of the same local name.
    if ((full === 'xmlns' || full.startsWith('xmlns:')) && key in attrs) continue;
    attrs[key] = entities((a[2] ?? a[3] ?? '').replace(/[\t\r\n]/g, ' '));
  }
  // After the last attribute only white space: anything else is not XML, and is not looked through for more.
  if (inner.slice(at).trim() !== '') throw unreadable();
  return { event: { t: 'open', name: local(m[0]), attrs, empty }, written: m[0] };
}

/**
 * XML text, fed in pieces, as its elements and text in order. Element and attribute names lose their prefix (`x:row`
 * is `row`). The five named entities and numeric ones are read; CDATA is text; comments and processing instructions
 * are passed over. Refused (`IMPORT_MESSAGES.unreadable`): a `<!DOCTYPE` (so no entity is ever defined by the file), an
 * entity it does not know, a tag longer than 65,536 characters, a run of text between two tags (character data,
 * entities and CDATA together) longer than `maxText` (the count starts again at every tag), a tag holding anything
 * but attributes after its name, an element closed out of order or never closed, elements nested more than 256 deep,
 * an element left open whose name is longer than 256 characters, and text that ends inside a tag.
 */
export class XmlScanner {
  /** What is not yet read: an unfinished tag, comment, CDATA or entity, from its start. */
  private rest = '';
  /** Where in `rest` the search for the end of an unfinished tag goes on, and the quote it is inside. */
  private resume = 0;
  private quote = '';
  /** Characters of text since the last tag. */
  private run = 0;
  /** The elements open, outermost first, by their names as written. */
  private readonly open: string[] = [];

  constructor(private readonly maxText: number) {}

  push(chunk: string): XmlEvent[] {
    this.rest += chunk;
    return this.scan(false);
  }

  end(): XmlEvent[] {
    const events = this.scan(true);
    if (this.rest !== '' || this.open.length > 0) throw unreadable();
    return events;
  }

  private text(text: string, out: XmlEvent[]): void {
    if (text === '') return;
    this.run += text.length;
    if (this.run > this.maxText) throw unreadable();
    out.push({ t: 'text', text });
  }

  /** Where the tag that starts at `from` ends (its `>`, not one inside a quoted value), or -1 when it has not ended yet. */
  private tagEnd(s: string, from: number): number {
    let i = Math.max(from + 1, this.resume);
    if (this.quote !== '') {
      const close = s.indexOf(this.quote, i);
      if (close < 0) {
        this.resume = s.length;
        return -1;
      }
      this.quote = '';
      i = close + 1;
    }
    for (;;) {
      MARKUP_END.lastIndex = i;
      const found = MARKUP_END.exec(s);
      if (found === null) {
        this.resume = s.length;
        return -1;
      }
      if (found[0] === '>') {
        this.resume = 0;
        return found.index;
      }
      const close = s.indexOf(found[0], found.index + 1);
      if (close < 0) {
        this.quote = found[0];
        this.resume = s.length;
        return -1;
      }
      i = close + 1;
    }
  }

  private scan(final: boolean): XmlEvent[] {
    const out: XmlEvent[] = [];
    const s = this.rest;
    let pos = 0;
    /** Keeps what is left from `at` for the next piece, unless this is the end. */
    const keep = (at: number, most: number): void => {
      if (final || s.length - at > most) throw unreadable();
      pos = at;
    };
    while (pos < s.length) {
      if (s.charCodeAt(pos) !== 60) {
        // Text up to the next tag. At the end of a piece, an entity or a CR that may go on in the next is kept.
        const lt = s.indexOf('<', pos);
        let stop = lt < 0 ? s.length : lt;
        if (lt < 0 && !final) {
          const amp = s.lastIndexOf('&', stop - 1);
          if (amp >= pos && s.indexOf(';', amp) < 0) {
            if (stop - amp > MOST_ENTITY) throw unreadable();
            stop = amp;
          } else if (s.charCodeAt(stop - 1) === 13) {
            stop -= 1;
          }
        }
        this.text(entities(lineEnds(s.slice(pos, stop))), out);
        pos = stop;
        if (lt < 0) break;
        continue;
      }
      if (s.startsWith('<!', pos) || (s.length - pos < 2 && !final)) {
        const head = s.slice(pos, pos + CDATA.length);
        if (head.length < CDATA.length && (CDATA.startsWith(head) || COMMENT.startsWith(head)) && !head.startsWith(COMMENT)) {
          keep(pos, MOST_TAG);
          break;
        }
        if (head.startsWith(COMMENT)) {
          const close = s.indexOf('-->', pos + COMMENT.length);
          if (close < 0) {
            keep(pos, MOST_TAG);
            break;
          }
          pos = close + 3;
          continue;
        }
        if (head === CDATA) {
          const close = s.indexOf(']]>', pos + CDATA.length);
          if (close < 0) {
            keep(pos, this.maxText - this.run + CDATA.length + 2);
            break;
          }
          this.text(lineEnds(s.slice(pos + CDATA.length, close)), out);
          pos = close + 3;
          continue;
        }
        if (s.startsWith('<!', pos)) throw unreadable();   // a document type, or any other declaration
      }
      if (s.startsWith('<?', pos)) {
        const close = s.indexOf('?>', pos + 2);
        if (close < 0) {
          keep(pos, MOST_TAG);
          break;
        }
        pos = close + 2;
        continue;
      }
      const end = this.tagEnd(s, pos);
      if (end < 0) {
        keep(pos, MOST_TAG);
        break;
      }
      if (end - pos + 1 > MOST_TAG) throw unreadable();
      const { event, written } = tag(s.slice(pos + 1, end));
      if (event.t === 'close') {
        if (this.open.pop() !== written) throw unreadable();
      } else if (event.t === 'open' && !event.empty) {
        if (this.open.length >= MOST_DEPTH || written.length > MOST_NAME) throw unreadable();
        this.open.push(written);
      }
      out.push(event);
      this.run = 0;
      pos = end + 1;
    }
    this.rest = s.slice(pos);
    if (pos > 0) this.resume = Math.max(0, this.resume - pos);
    return out;
  }
}
