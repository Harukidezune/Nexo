// Simula mouse e teclado no PC que está transmitindo (Windows, via SendInput)
let api = null;

if (process.platform === 'win32') {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');

  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t'
  });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t'
  });
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', {
    uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16'
  });
  const INPUT_UNION = koffi.union('INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
  const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_UNION });
  const SendInput = user32.func('__stdcall', 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT), 'int32']);
  const SIZE = koffi.sizeof(INPUT);

  api = {
    mouse(dx, dy, mouseData, flags) {
      SendInput(1, { type: 0, u: { mi: { dx, dy, mouseData, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }, SIZE);
    },
    key(scan, flags) {
      SendInput(1, { type: 1, u: { ki: { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }, SIZE);
    }
  };
}

const MOUSE = { MOVE: 0x1, ABSOLUTE: 0x8000, WHEEL: 0x800, HWHEEL: 0x1000 };
// botão do navegador (0 esq, 1 meio, 2 dir) -> [desce, sobe]
const BUTTONS = { 0: [0x2, 0x4], 1: [0x20, 0x40], 2: [0x8, 0x10] };
const KEY = { EXTENDED: 0x1, UP: 0x2, SCANCODE: 0x8 };

// KeyboardEvent.code -> [scan code, tecla estendida?]
const SC = {
  Escape: [0x01], Digit1: [0x02], Digit2: [0x03], Digit3: [0x04], Digit4: [0x05], Digit5: [0x06],
  Digit6: [0x07], Digit7: [0x08], Digit8: [0x09], Digit9: [0x0A], Digit0: [0x0B], Minus: [0x0C],
  Equal: [0x0D], Backspace: [0x0E], Tab: [0x0F], KeyQ: [0x10], KeyW: [0x11], KeyE: [0x12],
  KeyR: [0x13], KeyT: [0x14], KeyY: [0x15], KeyU: [0x16], KeyI: [0x17], KeyO: [0x18], KeyP: [0x19],
  BracketLeft: [0x1A], BracketRight: [0x1B], Enter: [0x1C], ControlLeft: [0x1D], KeyA: [0x1E],
  KeyS: [0x1F], KeyD: [0x20], KeyF: [0x21], KeyG: [0x22], KeyH: [0x23], KeyJ: [0x24], KeyK: [0x25],
  KeyL: [0x26], Semicolon: [0x27], Quote: [0x28], Backquote: [0x29], ShiftLeft: [0x2A],
  Backslash: [0x2B], KeyZ: [0x2C], KeyX: [0x2D], KeyC: [0x2E], KeyV: [0x2F], KeyB: [0x30],
  KeyN: [0x31], KeyM: [0x32], Comma: [0x33], Period: [0x34], Slash: [0x35], ShiftRight: [0x36],
  NumpadMultiply: [0x37], AltLeft: [0x38], Space: [0x39], CapsLock: [0x3A], F1: [0x3B], F2: [0x3C],
  F3: [0x3D], F4: [0x3E], F5: [0x3F], F6: [0x40], F7: [0x41], F8: [0x42], F9: [0x43], F10: [0x44],
  NumLock: [0x45], ScrollLock: [0x46], Numpad7: [0x47], Numpad8: [0x48], Numpad9: [0x49],
  NumpadSubtract: [0x4A], Numpad4: [0x4B], Numpad5: [0x4C], Numpad6: [0x4D], NumpadAdd: [0x4E],
  Numpad1: [0x4F], Numpad2: [0x50], Numpad3: [0x51], Numpad0: [0x52], NumpadDecimal: [0x53],
  IntlBackslash: [0x56], F11: [0x57], F12: [0x58], IntlRo: [0x73], NumpadComma: [0x7E],
  NumpadEnter: [0x1C, true], ControlRight: [0x1D, true], NumpadDivide: [0x35, true],
  PrintScreen: [0x37, true], AltRight: [0x38, true], Home: [0x47, true], ArrowUp: [0x48, true],
  PageUp: [0x49, true], ArrowLeft: [0x4B, true], ArrowRight: [0x4D, true], End: [0x4F, true],
  ArrowDown: [0x50, true], PageDown: [0x51, true], Insert: [0x52, true], Delete: [0x53, true],
  MetaLeft: [0x5B, true], MetaRight: [0x5C, true], ContextMenu: [0x5D, true]
};

const pressedKeys = new Set();
const pressedButtons = new Set();

function clamp01(v) { return Math.min(1, Math.max(0, Number(v) || 0)); }

function key(code, down) {
  const entry = SC[code];
  if (!entry || !api) return;
  const flags = KEY.SCANCODE | (entry[1] ? KEY.EXTENDED : 0) | (down ? 0 : KEY.UP);
  api.key(entry[0], flags);
  if (down) pressedKeys.add(code); else pressedKeys.delete(code);
}

function button(b, down) {
  const entry = BUTTONS[b];
  if (!entry || !api) return;
  api.mouse(0, 0, 0, entry[down ? 0 : 1]);
  if (down) pressedButtons.add(b); else pressedButtons.delete(b);
}

// Recebe as mensagens que vêm de quem está conectado
function handle(m) {
  if (!api || !m || typeof m !== 'object') return;
  switch (m.t) {
    case 'mm': // posição absoluta (0..1) na tela principal
      api.mouse(Math.round(clamp01(m.x) * 65535), Math.round(clamp01(m.y) * 65535), 0, MOUSE.MOVE | MOUSE.ABSOLUTE);
      break;
    case 'mr': { // movimento relativo (modo jogo)
      const dx = Math.max(-2000, Math.min(2000, Math.round(m.dx || 0)));
      const dy = Math.max(-2000, Math.min(2000, Math.round(m.dy || 0)));
      if (dx || dy) api.mouse(dx, dy, 0, MOUSE.MOVE);
      break;
    }
    case 'md': button(m.b, true); break;
    case 'mu': button(m.b, false); break;
    case 'wh': {
      const d = Math.max(-1200, Math.min(1200, Math.round(m.d || 0)));
      if (d) api.mouse(0, 0, d, MOUSE.WHEEL);
      break;
    }
    case 'kd': key(m.c, true); break;
    case 'ku': key(m.c, false); break;
  }
}

// Solta tudo que ficou apertado (quando alguém desconecta, por exemplo)
function releaseAll() {
  for (const c of [...pressedKeys]) key(c, false);
  for (const b of [...pressedButtons]) button(b, false);
}

module.exports = { handle, releaseAll, available: () => !!api };
