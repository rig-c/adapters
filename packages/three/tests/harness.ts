import { Group, OrthographicCamera } from 'three';
import { ThreeRenderer, getLivePageTextureCount, getPageRefCount, readMeshScreenVertices } from '../src/index.ts';
import { posed, host, views } from './host.ts';

import { format, geometry, picture } from './drawing.ts';
import { lifecycle, stateProbe, refusals, bufferBoundary } from './lifecycle.ts';
import { oracleRetentionProbe, liveLeaseProbe } from './live-lease.ts';
import { livePictureProbe } from './live-picture.ts';
import { poseColumnProbe } from './pose-column.ts';
import { mutableReuse, reuseLifecycle, reuseRefusals } from './reuse.ts';

export type { Mutant } from './drawing.ts';
export { format, geometry, picture, lifecycle, stateProbe, refusals, bufferBoundary, oracleRetentionProbe, liveLeaseProbe, livePictureProbe, poseColumnProbe };

const api = { format, geometry, picture, lifecycle, stateProbe, refusals, bufferBoundary, oracleRetentionProbe, liveLeaseProbe, livePictureProbe, poseColumnProbe };
declare global { interface Window { threeHarness: typeof api } }
window.threeHarness = api;

const boundaries = { ThreeRenderer, Group, host, posed, views, getLivePageTextureCount, getPageRefCount, readMeshScreenVertices, OrthographicCamera };
declare global { interface Window { threeBoundaries: typeof boundaries } }
window.threeBoundaries = boundaries;

const reuse = { mutableReuse, reuseLifecycle, reuseRefusals };
declare global { interface Window { threeReuse: typeof reuse } }
window.threeReuse = reuse;
