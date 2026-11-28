// Registry of per-module dev scenes (--dev=<name>). LEAD-owned; each devscene.js is owned by its module.
import * as vehicle from '../vehicle/devscene.js';
import * as cars from '../cars/devscene.js';
import * as world from '../world/devscene.js';
import * as audio from '../audio/devscene.js';
import * as fx from '../fx/devscene.js';
import * as ai from '../ai/devscene.js';
import * as ui from '../ui/devscene.js';
import * as net from '../net/devscene.js';
import * as modes from '../modes/devscene.js';
export const DEV_SCENES = { vehicle, cars, world, audio, fx, ai, ui, net, modes };
