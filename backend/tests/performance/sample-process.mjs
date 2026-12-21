// Loaded only by the CP-18 child process. CPU and RSS belong to the whole API process.
import { channel } from 'node:diagnostics_channel';
// The instrumented test process must not survive a disconnected SSH coordinator.
process.once('disconnect', () => process.exit(1));
channel('http.server.request.start').subscribe(({response}) => {
  const before = process.cpuUsage();
  response.once('finish', () => {
    const cpu = process.cpuUsage(before);
    process.send({ id: response.getHeader('X-Request-Id'), cpuUs: cpu.user+cpu.system, rss: process.memoryUsage.rss() });
  });
});
