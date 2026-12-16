// The interface's markup: htm tagged templates over Ink's components (no build step, no JSX). htm treats <Box> and
// <Text> as tag names: <Box> is Ink's; <Text> is Ink's Text with every string given to it cleaned first (one(): safeText,
// on one line). So whatever a mail, an event or a server wrote reaches the terminal cleaned even where a caller forgot
// to clean it; the callers clean it themselves anyway, before measuring its width (src/ui/text.js).

import React from 'react';
import { Box, Text as InkText } from 'ink';
import htm from 'htm';
import { one } from './text.js';

const cleanChild = (c) => (typeof c === 'string' || typeof c === 'number' ? one(String(c)) : Array.isArray(c) ? c.map(cleanChild) : c);

/** Ink's Text, its strings cleaned. */
export function Text({ children, ...props }) {
  return React.createElement(InkText, props, cleanChild(children));
}

const COMPONENTS = { Box, Text };
export const html = htm.bind((type, props, ...children) =>
  React.createElement(typeof type === 'string' && COMPONENTS[type] ? COMPONENTS[type] : type, props, ...children));
