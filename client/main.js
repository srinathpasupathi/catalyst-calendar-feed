'use strict';

// Titles and other text come from people. They are shown with textContent, never as HTML.

const API = '/server/calendar_feed';
const KEY_NAME = 'calendar-feed-key';
const $ = (id) => document.getElementById(id);

let editing = null; // { id, revision } of the event in the form
let newId = null; // Stays the same if saving fails, so a second try cannot create a second event.

function say(text, bad = false) {
  $('message').textContent = text;
  $('message').classList.toggle('bad', bad);
}

async function call(method, path, body) {
  let response;
  try {
    response = await fetch(API + path, {
      method,
      headers: { 'x-editor-key': sessionStorage.getItem(KEY_NAME) || '', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection. Check your network and try again.');
  }
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401) signOut();
  if (!response.ok) {
    throw new Error(answer.error?.message || (response.status === 429 ? 'Too much at once. Try again in a few seconds.' : 'The request failed. Try again.'));
  }
  return answer;
}

function showApp(signedIn) {
  $('key-form').hidden = signedIn;
  $('app').hidden = !signedIn;
  $('sign-out').hidden = !signedIn;
}

function signOut() {
  sessionStorage.removeItem(KEY_NAME);
  hideAddress();
  $('events').replaceChildren();
  $('links').replaceChildren();
  stopEditing();
  showApp(false);
}

/** Runs one action, with its button switched off, and shows any error. */
async function run(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    say(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function button(text, className, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  element.addEventListener('click', () => run(element, action));
  return element;
}

function row(title, facts, buttons, over) {
  const li = document.createElement('li');
  li.classList.toggle('over', over);
  const strong = document.createElement('strong');
  strong.textContent = title;
  li.append(strong, ...facts.filter(Boolean).map((fact) => {
    const small = document.createElement('small');
    small.textContent = fact;
    return small;
  }), ...buttons);
  return li;
}

// The times are local times of the event. "UTC" here only stops the browser from moving them.
const show = (local, options) => new Date(`${local}${local.length > 10 ? ':00' : 'T00:00:00'}Z`).toLocaleString(undefined, { ...options, timeZone: 'UTC' });
const day = (local) => show(local, { dateStyle: 'medium' });
const dayAndTime = (local) => show(local, { dateStyle: 'medium', timeStyle: 'short' });

function when(event) {
  if (event.firstDay) return event.firstDay === event.lastDay ? day(event.firstDay) : `${day(event.firstDay)} to ${day(event.lastDay)}`;
  return `${dayAndTime(event.start)} to ${dayAndTime(event.end)}, ${event.timeZone}`;
}

function eventRow(event) {
  const buttons = [button(event.cancelled ? 'Bring back' : 'Edit', 'quiet', () => startEditing(event))];
  if (!event.cancelled) {
    buttons.push(button('Cancel event', 'danger', async () => {
      if (!window.confirm(`Cancel "${event.title}"? It stays in the feed, marked as cancelled.`)) return;
      await call('POST', `/events/${event.id}/cancel`, { revision: event.revision });
      if (editing?.id === event.id) stopEditing();
      await loadEvents();
      say('Cancelled.');
    }));
  }
  return row(event.title, [when(event), event.place, event.cancelled ? 'Cancelled' : ''], buttons, event.cancelled);
}

function linkRow(link) {
  if (!link.active) return row(link.label, ['Ended'], [], true);
  return row(link.label, [`Made on ${new Date(link.savedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}`], [
    button('Replace', 'quiet', async () => {
      if (!window.confirm(`Replace the address of "${link.label}"? The old one stops working, and everyone has to subscribe again.`)) return;
      showAddress(link.label, await call('POST', `/links/${link.id}/replace`, { revision: link.revision }));
      await loadLinks();
    }),
    button('End', 'danger', async () => {
      if (!window.confirm(`End the address of "${link.label}"? It cannot be used again.`)) return;
      await call('POST', `/links/${link.id}/revoke`, { revision: link.revision });
      hideAddress();
      await loadLinks();
      say('The address no longer works.');
    }),
  ], false);
}

async function loadEvents() {
  const { events } = await call('GET', '/events');
  $('events').replaceChildren(...events.map(eventRow));
  $('no-events').hidden = events.length > 0;
}

async function loadLinks() {
  const { links } = await call('GET', '/links');
  $('links').replaceChildren(...links.map(linkRow));
}

function showAddress(label, { feedPath }) {
  const url = new URL(feedPath, location.origin);
  $('address-title').textContent = `The new address for "${label}".`;
  $('address').value = url.href;
  $('subscribe').href = url.href.replace(/^https?:/, 'webcal:');
  $('new-address').hidden = false;
  $('address').focus();
  $('address').select();
  say('');
}

function hideAddress() {
  $('new-address').hidden = true;
  $('address').value = '';
  $('subscribe').removeAttribute('href');
}

function showDays(allDay) {
  $('all-day').checked = allDay;
  $('timed').hidden = allDay;
  $('days').hidden = !allDay;
  for (const id of ['start', 'end', 'zone']) $(id).required = !allDay;
  $('first-day').required = allDay;
}

function stopEditing() {
  editing = null;
  newId = null;
  $('event-form').reset();
  $('zone').value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  showDays(false);
  $('form-title').textContent = 'Add an event';
  $('stop-editing').hidden = true;
}

function startEditing(event) {
  stopEditing();
  editing = { id: event.id, revision: event.revision };
  for (const id of ['title', 'place', 'details', 'link']) $(id).value = event[id];
  showDays(Boolean(event.firstDay));
  if (event.firstDay) {
    $('first-day').value = event.firstDay;
    $('last-day').value = event.lastDay;
  } else {
    $('start').value = event.start;
    $('end').value = event.end;
    $('zone').value = event.timeZone;
  }
  $('form-title').textContent = event.cancelled ? 'Bring back this event' : 'Edit this event';
  $('stop-editing').hidden = false;
  $('form-title').focus();
}

$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    sessionStorage.setItem(KEY_NAME, $('key').value.trim());
    $('key').value = '';
    await start();
    say('');
  });
});

$('sign-out').addEventListener('click', () => {
  signOut();
  say('The key was removed from this tab.');
});

$('all-day').addEventListener('change', () => showDays($('all-day').checked));
$('stop-editing').addEventListener('click', stopEditing);

$('event-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    const body = Object.fromEntries(['title', 'place', 'details', 'link'].map((id) => [id, $(id).value]));
    if ($('all-day').checked) {
      body.firstDay = $('first-day').value;
      if ($('last-day').value) body.lastDay = $('last-day').value;
    } else {
      Object.assign(body, { start: $('start').value, end: $('end').value, timeZone: $('zone').value.trim() });
    }
    if (editing) body.revision = editing.revision;
    else newId ??= crypto.randomUUID();
    await call('PUT', `/events/${editing ? editing.id : newId}`, body);
    stopEditing();
    await loadEvents();
    say('Saved. Calendar apps show it when they look at the feed again, which can take hours.');
  });
});

$('link-form').addEventListener('submit', (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    const label = $('label').value;
    const answer = await call('POST', '/links', { label });
    $('link-form').reset();
    showAddress(label, answer);
    await loadLinks();
  });
});

$('copy').addEventListener('click', () => run($('copy'), async () => {
  try {
    await navigator.clipboard.writeText($('address').value);
  } catch {
    $('address').select();
    throw new Error('Copying did not work. The address is selected, so copy it yourself.');
  }
  say('Copied.');
}));

async function start() {
  await Promise.all([loadEvents(), loadLinks()]);
  showApp(true);
}

for (const zone of ['UTC', ...Intl.supportedValuesOf('timeZone')]) {
  const option = document.createElement('option');
  option.value = zone;
  $('zones').append(option);
}
stopEditing();
if (sessionStorage.getItem(KEY_NAME)) start().catch((error) => say(error.message, true));
