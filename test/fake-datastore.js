'use strict';

// A small Data Store in memory. It answers the REST calls of the real SDK and
// knows only the ZCQL that this repo uses. Anything else is a 400.
//
// It copies behaviour measured on a live project on 25 December 2026:
//   - integers come back as text
//   - "=" and LIKE ignore case, LIKE also ignores accents, a unique column does not
//   - LIMIT counts from 1 and cannot be over 300, and 300 is also the default
// It is stricter in two places, so that the tests notice missing checks: it shortens text that
// is too long for its column, and it stops a DELETE early. It is not proof of how the live service behaves.

const fs = require('node:fs');

/** Reads the tables from README.md, so the setup steps and the code cannot drift apart. */
function tablesFromReadme(file) {
  const tables = {};
  let table;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const heading = /^\s*`(\w+)`$/.exec(line);
    if (heading) { table = tables[heading[1]] = {}; continue; }
    const row = /^\s*\| `(\w+)` \| (Var Char|Text|BigInt|Int|Double|Boolean)(?:, (\d+))? \| ([^|]*)\|/.exec(line);
    if (row && table) {
      table[row[1]] = { type: row[2], length: Number(row[3]) || (row[2] === 'Text' ? 10000 : null), unique: /Unique/.test(row[4]), mandatory: /Mandatory/.test(row[4]) };
    } else if (line.trim() && !line.trim().startsWith('|')) table = undefined;
  }
  return tables;
}

class Refused extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const badQuery = (message) => new Refused(400, 'ZCQL QUERY ERROR', message);

const lower = (value) => String(value ?? '').toLowerCase();
const plain = (value) => lower(value).normalize('NFD').replace(/\p{M}/gu, '');

function createDatastore(schema) {
  const rows = Object.fromEntries(Object.keys(schema).map((name) => [name, []]));
  let nextId = 10000000000000001n;

  function column(table, name) {
    if (name === 'ROWID') return { type: 'BigInt' };
    if (!Object.hasOwn(schema[table], name)) throw badQuery(`Unknown column ${table}.${name}`);
    return schema[table][name];
  }

  function store(table, values, current = {}) {
    const row = { ...current };
    for (const [name, value] of Object.entries(values)) {
      if (name === 'ROWID') continue;
      const { type, length } = column(table, name);
      if (/Int/.test(type) && !Number.isSafeInteger(value)) throw new Refused(400, 'INVALID_INPUT', `${name} needs a whole number`);
      if (type === 'Boolean' && typeof value !== 'boolean') throw new Refused(400, 'INVALID_INPUT', `${name} needs a boolean`);
      if (type === 'Text' && value.length > length) throw new Refused(400, 'INVALID_INPUT', `${name} is too long`);
      row[name] = type === 'Var Char' ? String(value).slice(0, length) : value;
    }
    for (const [name, { unique, mandatory }] of Object.entries(schema[table])) {
      if (mandatory && (row[name] === undefined || row[name] === '')) throw new Refused(400, 'MANDATORY_MISSING', `${name} is mandatory`);
      if (unique && rows[table].some((other) => other !== current && other[name] === row[name])) throw new Refused(409, 'DUPLICATE_VALUE', `Duplicate value for ${name}`);
    }
    return row;
  }

  const output = (table, row, names) => Object.fromEntries(names.map((name) => {
    const value = row[name];
    return [name, value === undefined ? null : /Int/.test(column(table, name).type) ? String(value) : value];
  }));
  const wholeRow = (table, row) => output(table, row, ['ROWID', ...Object.keys(schema[table])]);

  function insert(table, values) {
    const row = store(table, values);
    row.ROWID = String(nextId++);
    rows[table].push(row);
    return wholeRow(table, row);
  }

  function update(table, values) {
    const row = rows[table].find((r) => r.ROWID === String(values.ROWID));
    if (!row) throw new Refused(404, 'INVALID_ID', 'No such row');
    Object.assign(row, store(table, values, row));
    return wholeRow(table, row);
  }

  function run(zcql) {
    const tokens = zcql.match(/'(?:[^']|'')*'|[A-Za-z_]\w*|\d+|>=|<=|[=<>(),*]|\S/g);
    const peek = () => tokens[0]?.toUpperCase();
    const take = (expected) => {
      const token = tokens.shift();
      if (token === undefined || (expected && token.toUpperCase() !== expected)) throw badQuery(`Expected ${expected || 'more'} near ${token}`);
      return token;
    };
    const skip = (word) => peek() === word && Boolean(tokens.shift());
    const value = () => {
      const token = take();
      if (/^\d+$/.test(token)) return Number(token);
      if (!token.startsWith("'") || token.length < 2) throw badQuery(`Not a value: ${token}`);
      return token.slice(1, -1).replaceAll("''", "'");
    };

    const verb = take().toUpperCase();
    if (verb !== 'SELECT' && verb !== 'DELETE') throw badQuery(`Unknown statement ${verb}`);
    const names = [];
    if (verb === 'SELECT') do names.push(take()); while (skip(','));
    take('FROM');
    const table = take();
    if (!Object.hasOwn(schema, table)) throw badQuery(`Unknown table ${table}`);
    const tests = [];
    if (skip('WHERE')) {
      do {
        const name = take();
        const numeric = /Int|Double/.test(column(table, name).type);
        const equal = (a, b) => (numeric ? BigInt(a) === BigInt(b) : lower(a) === lower(b));
        const operator = take().toUpperCase();
        if (operator === '=') {
          // Keep long ROWIDs exact.
          const wanted = numeric ? take() : value();
          if (numeric && !/^\d+$/.test(wanted)) throw badQuery('Not a number');
          tests.push((row) => equal(row[name], wanted));
        } else if (operator === '>') {
          const wanted = BigInt(take());
          tests.push((row) => BigInt(row[name]) > wanted);
        } else if (operator === 'IN') {
          take('(');
          const list = [];
          do list.push(numeric ? take() : value()); while (skip(','));
          take(')');
          tests.push((row) => list.some((wanted) => equal(row[name], wanted)));
        } else if (operator === 'LIKE') {
          const pattern = [...plain(value())].map((c) => (c === '*' ? '[^]*' : c === '?' ? '[^]' : c.replace(/[\\^$.|+()[\]{}/]/, '\\$&'))).join('');
          const regex = new RegExp(`^${pattern}$`, 'u');
          tests.push((row) => regex.test(plain(row[name])));
        } else throw badQuery(`Unknown operator ${operator}`);
      } while (skip('AND'));
      if (tests.length > 5) throw badQuery('More than five conditions');
    }
    let found = rows[table].filter((row) => tests.every((matches) => matches(row)));
    if (verb === 'DELETE') {
      if (tokens.length || !tests.length) throw badQuery('Unexpected end of DELETE');
      found = found.slice(0, 300); // The code must repeat a DELETE until no rows are left.
      rows[table] = rows[table].filter((row) => !found.includes(row));
      return [{ [table]: { DELETED_ROWS_COUNT: String(found.length) } }];
    }
    if (skip('ORDER')) {
      take('BY');
      const name = take();
      column(table, name);
      const sign = skip('DESC') ? -1 : (skip('ASC'), 1);
      const key = (row) => (name === 'ROWID' ? BigInt(row[name]) : row[name]);
      found = [...found].sort((a, b) => sign * (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    }
    let from = 1;
    let count = 300;
    if (skip('LIMIT')) {
      count = value();
      if (skip(',')) { from = Math.max(count, 1); count = value(); }
      if (count > 300) throw badQuery('ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    }
    if (tokens.length) throw badQuery(`Unexpected ${tokens[0]}`);
    return found.slice(from - 1, from - 1 + count).map((row) => ({ [table]: output(table, row, names) }));
  }

  /** Answers one HTTP call of the SDK, or returns null if it is not for Data Store. */
  function respond({ method, path, body }) {
    try {
      if (path.endsWith('/query')) return { body: { status: 'success', data: run(JSON.parse(body).query) } };
      const table = /\/table\/(\w+)\/row$/.exec(path)?.[1];
      if (!table) return null;
      if (!Object.hasOwn(schema, table)) throw new Refused(404, 'INVALID_ID', 'No such table');
      const action = { POST: insert, PATCH: update }[method];
      return { body: { status: 'success', data: JSON.parse(body).map((row) => action(table, row)) } };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { status: error.status, body: { status: 'failure', data: { error_code: error.code, message: error.message } } };
    }
  }
  return { rows, respond, run };
}

module.exports = { tablesFromReadme, createDatastore };
