import { setInstance } from '../src/instance';
import { readInstance } from './instance';

// Tests run against the example instance. An instance's own tests in
// config/instances/<id>/ load their instance themselves.
const { forum, registry } = readInstance('example');
setInstance(forum, registry);
