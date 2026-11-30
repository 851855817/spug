import React from 'react';
import ReactDOM from 'react-dom';
import {act} from 'react-dom/test-utils';
import GroupListSplit from './GroupListSplit';

let root;
let viewport;
let notifyLayout;
const originalObserver = window.ResizeObserver;

function render(page = 'host') {
  act(() => {
    ReactDOM.render(<GroupListSplit key={page} preference={page} sidebar={<span>分组</span>}>
      <span>表格</span>
    </GroupListSplit>, root);
  });
}

function handle() {return root.querySelector('[role="separator"]');}
function width() {return Number(handle().getAttribute('aria-valuenow'));}

function pointer(target, type, clientX, pointerId = 1) {
  const event = new Event(type, {bubbles: true, cancelable: true});
  Object.defineProperties(event, {clientX: {value: clientX}, pointerId: {value: pointerId}, button: {value: 0}});
  act(() => {target.dispatchEvent(event);});
}

function drag(delta) {
  pointer(handle(), 'pointerdown', 300);
  pointer(document, 'pointermove', 300 + delta);
  pointer(document, 'pointerup', 300 + delta);
}

beforeEach(() => {
  localStorage.clear();
  viewport = 1200;
  window.ResizeObserver = class {
    constructor(callback) {notifyLayout = callback;}
    observe() {}
    disconnect() {}
  };
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({width: viewport}));
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  act(() => {ReactDOM.unmountComponentAtNode(root);});
  root.remove();
  window.ResizeObserver = originalObserver;
  jest.restoreAllMocks();
});

test('dragging updates the sidebar immediately and each page remembers its own width', () => {
  render();
  expect(width()).toBe(300);
  pointer(handle(), 'pointerdown', 300);
  pointer(document, 'pointermove', 400);
  expect(width()).toBe(400);
  pointer(document, 'pointerup', 400, 2);
  pointer(document, 'pointermove', 440);
  pointer(document, 'pointerup', 440);
  expect(width()).toBe(440);
  render('baota');
  expect(width()).toBe(300);
  drag(-45);
  expect(width()).toBe(255);
  render();
  expect(width()).toBe(440);
  render('baota');
  expect(width()).toBe(255);
});

test('limits keep room for the table and resizing the window does not overwrite a preference', () => {
  render();
  drag(1000);
  expect(width()).toBe(Number(handle().getAttribute('aria-valuemax')));
  const savedWidth = width();
  viewport = 800;
  act(() => {notifyLayout();});
  expect(width()).toBeLessThan(savedWidth);
  viewport = 680;
  act(() => {notifyLayout();});
  expect(handle()).toBeNull();
  expect(root.textContent).toContain('分组表格');
  viewport = 1200;
  act(() => {notifyLayout();});
  expect(width()).toBe(savedWidth);
});

test('keyboard adjustment, drag cancellation and double-click reset preserve the expected width', () => {
  render();
  act(() => {handle().dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));});
  expect(width()).toBe(320);
  pointer(handle(), 'pointerdown', 320);
  pointer(document, 'pointermove', 490);
  expect(width()).toBe(490);
  pointer(document, 'pointercancel', 490);
  expect(width()).toBe(320);
  act(() => {handle().dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));});
  expect(width()).toBe(300);
  render('baota');
  render();
  expect(width()).toBe(300);
});
