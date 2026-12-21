# Changelog

## [v2.1.0](https://github.com/dashersw/cote/tree/v2.1.0) (2026-12-21)

[Full Changelog](https://github.com/dashersw/cote/compare/v2.0.1...v2.1.0)

- Publish and subscribe through Actors or the top-level `cote.publish()`, `cote.subscribe()` and `cote.unsubscribe()` methods. Use `actor.sockend(io)` or `cote.sockend(io)` to connect Socket.IO clients.
- Follow requests, replies and published events across services in the monitoring dashboard. Inspect individual traces, traffic, latency, errors, service discovery and connected web clients. Payload previews require explicit opt-in on both the service and the monitor.
- Use TypeScript contracts for requests and events. Existing JavaScript applications can continue using CommonJS and the legacy module paths.
- Set `COTE_MAX_FRAME_BYTES` to limit encoded request, reply and publication sizes.
- Preserve error names, messages, codes and JSON-safe data fields between upgraded peers. Remote stacks are omitted by default. Set `COTE_SEND_ERROR_STACK=true` on the responder to include them. Older peers retain their existing error format.
- Reduce the cost of selecting a responder and account for queued work when balancing by latency. Standalone Requesters retain round-robin routing by default.
- Handle messages that arrive in fragments and batch bursts of same-topic events between compatible monitored peers.
- Verify the identity of compatible peers before sending queued traffic when a restarted service reuses a port.
- Exclude attempts rejected before execution from time-balanced latency and pending calculations.
- Handle Socket.IO connections that arrive during bridge shutdown and skip reserved Socket.IO event names while preserving backend delivery.
- Keep the dashboard paused when it reconnects.

## [v2.0.1](https://github.com/dashersw/cote/tree/v2.0.1) (2026-12-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v2.0.0...v2.0.1)

- Document the Node.js 24 requirement, Redis discovery changes, and how cote routes requests between services with different handlers.
- Fix development dependency audit findings and move Coveralls reporting to GitHub Actions. Runtime dependencies are unchanged.

## [v2.0.0](https://github.com/dashersw/cote/tree/v2.0.0) (2026-12-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.3.0...v2.0.0)

- **Breaking change** — Cote now requires Node.js 24 or later. Upgrade Node.js before installing Cote 2, or stay on `cote@1` while migrating.
- Update `@dashersw/node-discover` to `^1.1.0`, which uses ioredis 6 for Redis discovery. The request and messaging APIs are unchanged from 1.3.0.

## [v1.3.0](https://github.com/dashersw/cote/tree/v1.3.0) (2026-12-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.2.2...v1.3.0)

- Register and remove handlers with `cote.on()` and `cote.off()`, send requests with `cote.send()`, and create independent instances with `cote.create()`.
- Route requests by registered handler and balance each request type independently. Standalone Requesters and Responders retain their existing defaults. Set `routeByType: true` on both sides to opt in.
- Serialize port lookups so components starting together on Linux can bind to distinct ports.

## [v1.2.2](https://github.com/dashersw/cote/tree/v1.2.2) (2026-12-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.2.1...v1.2.2)

- Limit `@dashersw/node-discover` to `~1.0.7` so fresh installs avoid the Node.js 22 requirement introduced in 1.1.0.

## [v1.2.1](https://github.com/dashersw/cote/tree/v1.2.1) (2026-12-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.2.0...v1.2.1)

- Add `cote.drain()` for coordinated shutdown with a shared deadline. Upgrade requesters first so they can reroute requests rejected by draining responders.
- Keep subset routing intact when a replacement reuses a port and advance port selection after bind collisions.
- Update runtime dependencies, migrate the test and lint tooling, and improve network test cleanup.

## [v1.2.0](https://github.com/dashersw/cote/tree/v1.2.0) (2024-11-16)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.1.0...v1.2.0)

**Implemented enhancements:**

- Upgrade to socket.io 4.8.1
- Run npm audit fix—no production dependencies are affected, this is only for development dependencies

## [v1.1.0](https://github.com/dashersw/cote/tree/v1.1.0) (2024-06-13)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.0.3...v1.1.0)

**Closed issues:**

- Remove hiredis dependency [\#258](https://github.com/dashersw/cote/issues/258)
- Requester can see the Responder but dont send request to it [\#267](https://github.com/dashersw/cote/issues/267)
- Hide "no listeners found for event" log [\#265](https://github.com/dashersw/cote/issues/265)
- Can't start cote due to port issue [\#263](https://github.com/dashersw/cote/issues/263)
- Select port used [\#262](https://github.com/dashersw/cote/issues/262)
- Cote not working with AWS Autoscalling instances. [\#261](https://github.com/dashersw/cote/issues/261)
- hiredis dependency preventing using node versions \> 10? [\#256](https://github.com/dashersw/cote/issues/256)
- Invalid 'main' field - node-discover [\#255](https://github.com/dashersw/cote/issues/255)
- K3S Kubernetes Cluster: TypeError \[ERR_INVALID_ARG_TYPE\]: The "options.port" property must be one of type number or string. Received null [\#254](https://github.com/dashersw/cote/issues/254)
- Authentication consideration [\#53](https://github.com/dashersw/cote/issues/53)

**Merged pull requests:**

- Fix typo for README.md [\#272](https://github.com/dashersw/cote/pull/272) ([ymzEmre](https://github.com/ymzEmre))

## [v1.0.3](https://github.com/dashersw/cote/tree/v1.0.3) (2021-08-16)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.0.1...v1.0.3)

**Closed issues:**

- Using cotejs on k3s cluster [\#253](https://github.com/dashersw/cote/issues/253)
- cote.js actively maintained? [\#244](https://github.com/dashersw/cote/issues/244)
- Recommended approach to version Cote microservices? [\#234](https://github.com/dashersw/cote/issues/234)
- Cote is not broadcasting service discovery packets through weave network [\#80](https://github.com/dashersw/cote/issues/80)
- connect EADDRNOTAVAIL 0.0.0.0:8000 [\#74](https://github.com/dashersw/cote/issues/74)

**Merged pull requests:**

- Readme FAQ: Removed the part about no 1.0 release [\#251](https://github.com/dashersw/cote/pull/251) ([karimmakhloufi](https://github.com/karimmakhloufi))
- Update deps and ava [\#232](https://github.com/dashersw/cote/pull/232) ([dashersw](https://github.com/dashersw))

## [v1.0.1](https://github.com/dashersw/cote/tree/v1.0.1) (2020-11-16)

[Full Changelog](https://github.com/dashersw/cote/compare/v1.0.0...v1.0.1)

**Closed issues:**

- Publish version 1.0.0 [\#163](https://github.com/dashersw/cote/issues/163)

**Merged pull requests:**

- Bugfix responding to wildcard events with promises [\#230](https://github.com/dashersw/cote/pull/230) ([jessety](https://github.com/jessety))

## [v1.0.0](https://github.com/dashersw/cote/tree/v1.0.0) (2019-12-29)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.21.1...v1.0.0)

**Release cote version 1.0.0.**

Cote has been stable and backwards compatible since the very first commit, with the exception of deprecating older Node.js versions. It hasn't received new major features in the past year, and with all its users and community, it's now time to release this version as 1.0.0.

With this release cote drops support for Node.js version 6 and 8, which allows us to remove Babel transpilation which was only used for the object spread operator.

**Breaking changes:**

- Require minimum Node.js version of 10 and remove babel transpiling [\#207](https://github.com/dashersw/cote/pull/207) ([dashersw](https://github.com/dashersw))

**Implemented enhancements:**

- Add changelog [\#208](https://github.com/dashersw/cote/pull/208) ([dashersw](https://github.com/dashersw))
- Added NodeJS 12 support [\#194](https://github.com/dashersw/cote/pull/194) ([gnought](https://github.com/gnought))
- Fixed prepublish that deprecated in npm@5 [\#192](https://github.com/dashersw/cote/pull/192) ([gnought](https://github.com/gnought))
- Fixed missing err argument in client.js example [\#191](https://github.com/dashersw/cote/pull/191) ([gnought](https://github.com/gnought))

**Closed issues:**

- Missing change log and release notes. [\#181](https://github.com/dashersw/cote/issues/181)

## [v0.21.1](https://github.com/dashersw/cote/tree/v0.21.1) (2019-09-29)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.21.0...v0.21.1)

## [v0.21.0](https://github.com/dashersw/cote/tree/v0.21.0) (2019-09-28)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.20.3...v0.21.0)

## [v0.20.3](https://github.com/dashersw/cote/tree/v0.20.3) (2019-09-28)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.20.2...v0.20.3)

## [v0.20.2](https://github.com/dashersw/cote/tree/v0.20.2) (2019-09-28)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.20.1...v0.20.2)

**Implemented enhancements:**

- Log a warning to the console if there are no handlers for a specific event [\#168](https://github.com/dashersw/cote/issues/168)

**Merged pull requests:**

- feature: Log message when no listener for event [\#189](https://github.com/dashersw/cote/pull/189) ([otothea](https://github.com/otothea))

## [v0.20.1](https://github.com/dashersw/cote/tree/v0.20.1) (2019-08-11)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.20.0...v0.20.1)

**Closed issues:**

- Document the use of DISCOVERY_HOSTNAME environment variable [\#160](https://github.com/dashersw/cote/issues/160)

**Merged pull requests:**

- Improve docs around redis and DISCOVERY_HOSTNAME [\#170](https://github.com/dashersw/cote/pull/170) ([drubin](https://github.com/drubin))

## [v0.20.0](https://github.com/dashersw/cote/tree/v0.20.0) (2019-04-07)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.19.1...v0.20.0)

**Implemented enhancements:**

- Add colors to colorless code blocks [\#158](https://github.com/dashersw/cote/pull/158) ([ScottRudiger](https://github.com/ScottRudiger))

## [v0.19.1](https://github.com/dashersw/cote/tree/v0.19.1) (2019-02-05)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.19.0...v0.19.1)

## [v0.19.0](https://github.com/dashersw/cote/tree/v0.19.0) (2019-01-25)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.18.4...v0.19.0)

**Merged pull requests:**

- Add ability to target subgroups of Requesters [\#150](https://github.com/dashersw/cote/pull/150) ([pelzerim](https://github.com/pelzerim))
- Using PM2 Cluster Properly - README [\#149](https://github.com/dashersw/cote/pull/149) ([knoxcard](https://github.com/knoxcard))

## [v0.18.4](https://github.com/dashersw/cote/tree/v0.18.4) (2019-01-06)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.18.3...v0.18.4)

## [v0.18.3](https://github.com/dashersw/cote/tree/v0.18.3) (2018-12-24)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.18.2...v0.18.3)

## [v0.18.2](https://github.com/dashersw/cote/tree/v0.18.2) (2018-12-24)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.18.1...v0.18.2)

## [v0.18.1](https://github.com/dashersw/cote/tree/v0.18.1) (2018-12-23)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.18.0...v0.18.1)

**Merged pull requests:**

- More documentation for Sockend [\#132](https://github.com/dashersw/cote/pull/132) ([matejthetree](https://github.com/matejthetree))

## [v0.18.0](https://github.com/dashersw/cote/tree/v0.18.0) (2018-10-03)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.5...v0.18.0)

## [v0.17.5](https://github.com/dashersw/cote/tree/v0.17.5) (2018-10-03)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.4...v0.17.5)

## [v0.17.4](https://github.com/dashersw/cote/tree/v0.17.4) (2018-10-03)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.3...v0.17.4)

**Merged pull requests:**

- Add timeout to request [\#125](https://github.com/dashersw/cote/pull/125) ([cakuki](https://github.com/cakuki))

## [v0.17.3](https://github.com/dashersw/cote/tree/v0.17.3) (2018-09-30)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.2...v0.17.3)

## [v0.17.2](https://github.com/dashersw/cote/tree/v0.17.2) (2018-09-30)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.1...v0.17.2)

**Merged pull requests:**

- update readme.md [\#127](https://github.com/dashersw/cote/pull/127) ([matejthetree](https://github.com/matejthetree))
- Update README.md [\#124](https://github.com/dashersw/cote/pull/124) ([roblabat](https://github.com/roblabat))
- Update README.md [\#121](https://github.com/dashersw/cote/pull/121) ([matejthetree](https://github.com/matejthetree))
- Update README.md [\#120](https://github.com/dashersw/cote/pull/120) ([matejthetree](https://github.com/matejthetree))

## [v0.17.1](https://github.com/dashersw/cote/tree/v0.17.1) (2018-08-19)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.17.0...v0.17.1)

## [v0.17.0](https://github.com/dashersw/cote/tree/v0.17.0) (2018-06-25)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.16.2...v0.17.0)

**Merged pull requests:**

- Sockend rooms with message as wrapper [\#104](https://github.com/dashersw/cote/pull/104) ([orrgal1](https://github.com/orrgal1))
- Updated the broadcast address [\#94](https://github.com/dashersw/cote/pull/94) ([tk120404](https://github.com/tk120404))

## [v0.16.2](https://github.com/dashersw/cote/tree/v0.16.2) (2018-02-19)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.16.1...v0.16.2)

## [v0.16.1](https://github.com/dashersw/cote/tree/v0.16.1) (2017-12-19)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.16.0...v0.16.1)

## [v0.16.0](https://github.com/dashersw/cote/tree/v0.16.0) (2017-11-29)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.15.1...v0.16.0)

**Implemented enhancements:**

- ES6 rewrite [\#37](https://github.com/dashersw/cote/issues/37)

**Merged pull requests:**

- renamed Requester to Responder [\#67](https://github.com/dashersw/cote/pull/67) ([robophil](https://github.com/robophil))

## [v0.15.1](https://github.com/dashersw/cote/tree/v0.15.1) (2017-07-09)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.15.0...v0.15.1)

## [v0.15.0](https://github.com/dashersw/cote/tree/v0.15.0) (2017-07-09)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.14.1...v0.15.0)

## [v0.14.1](https://github.com/dashersw/cote/tree/v0.14.1) (2017-06-04)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.14.0...v0.14.1)

## [v0.14.0](https://github.com/dashersw/cote/tree/v0.14.0) (2017-06-04)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.13.2...v0.14.0)

**Implemented enhancements:**

- Quit retrying connection after a set amount of tries / time [\#16](https://github.com/dashersw/cote/issues/16)

**Merged pull requests:**

- ES6 rewrite [\#45](https://github.com/dashersw/cote/pull/45) ([dashersw](https://github.com/dashersw))
- Fix \#34 Check statusLogsEnabled option when logging online status [\#40](https://github.com/dashersw/cote/pull/40) ([otothea](https://github.com/otothea))

## [v0.13.2](https://github.com/dashersw/cote/tree/v0.13.2) (2017-05-08)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.13.1...v0.13.2)

## [v0.13.1](https://github.com/dashersw/cote/tree/v0.13.1) (2017-05-08)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.13.0...v0.13.1)

## [v0.13.0](https://github.com/dashersw/cote/tree/v0.13.0) (2017-04-27)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.12.1...v0.13.0)

**Closed issues:**

- Add Promise support [\#36](https://github.com/dashersw/cote/issues/36)

## [v0.12.1](https://github.com/dashersw/cote/tree/v0.12.1) (2017-04-26)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.12.0...v0.12.1)

## [v0.12.0](https://github.com/dashersw/cote/tree/v0.12.0) (2017-04-26)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.11.0...v0.12.0)

**Closed issues:**

- Implement preliminary internal queue for requesters [\#24](https://github.com/dashersw/cote/issues/24)

## [v0.11.0](https://github.com/dashersw/cote/tree/v0.11.0) (2017-04-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.10.1...v0.11.0)

## [v0.10.1](https://github.com/dashersw/cote/tree/v0.10.1) (2017-04-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.10.0...v0.10.1)

**Implemented enhancements:**

- Add a GUI for Monitor component [\#9](https://github.com/dashersw/cote/issues/9)

## [v0.10.0](https://github.com/dashersw/cote/tree/v0.10.0) (2017-02-05)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.9.3...v0.10.0)

## [v0.9.3](https://github.com/dashersw/cote/tree/v0.9.3) (2017-01-20)

[Full Changelog](https://github.com/dashersw/cote/compare/monitoring-tool...v0.9.3)

## [monitoring-tool](https://github.com/dashersw/cote/tree/monitoring-tool) (2016-08-24)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.9.2...monitoring-tool)

## [v0.9.2](https://github.com/dashersw/cote/tree/v0.9.2) (2016-08-24)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.9.1...v0.9.2)

**Merged pull requests:**

- Fix some of the linter issues [\#26](https://github.com/dashersw/cote/pull/26) ([frontconnect](https://github.com/frontconnect))

## [v0.9.1](https://github.com/dashersw/cote/tree/v0.9.1) (2016-07-15)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.9.0...v0.9.1)

## [v0.9.0](https://github.com/dashersw/cote/tree/v0.9.0) (2016-07-12)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.8...v0.9.0)

## [v0.8.8](https://github.com/dashersw/cote/tree/v0.8.8) (2016-07-11)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.7...v0.8.8)

## [v0.8.7](https://github.com/dashersw/cote/tree/v0.8.7) (2016-06-22)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.6...v0.8.7)

## [v0.8.6](https://github.com/dashersw/cote/tree/v0.8.6) (2016-06-22)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.5...v0.8.6)

**Closed issues:**

- Let components use hostnames when establishing connection [\#25](https://github.com/dashersw/cote/issues/25)

## [v0.8.5](https://github.com/dashersw/cote/tree/v0.8.5) (2016-06-21)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.4...v0.8.5)

## [v0.8.4](https://github.com/dashersw/cote/tree/v0.8.4) (2016-04-06)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.3...v0.8.4)

## [v0.8.3](https://github.com/dashersw/cote/tree/v0.8.3) (2016-04-03)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.2...v0.8.3)

**Merged pull requests:**

- Fix for leaking socket connections [\#21](https://github.com/dashersw/cote/pull/21) ([dmitry-ilin](https://github.com/dmitry-ilin))

## [v0.8.2](https://github.com/dashersw/cote/tree/v0.8.2) (2016-03-28)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.1...v0.8.2)

**Merged pull requests:**

- feature\(port\): Adds advertisement port option [\#20](https://github.com/dashersw/cote/pull/20) ([kenjones-cisco](https://github.com/kenjones-cisco))

## [v0.8.1](https://github.com/dashersw/cote/tree/v0.8.1) (2016-02-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.8.0...v0.8.1)

**Implemented enhancements:**

- Allow disabling monitor screen [\#18](https://github.com/dashersw/cote/issues/18)
- Add health checks and monitoring [\#17](https://github.com/dashersw/cote/issues/17)

## [v0.8.0](https://github.com/dashersw/cote/tree/v0.8.0) (2016-02-20)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.7.2...v0.8.0)

## [v0.7.2](https://github.com/dashersw/cote/tree/v0.7.2) (2016-01-14)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.7.1...v0.7.2)

## [v0.7.1](https://github.com/dashersw/cote/tree/v0.7.1) (2016-01-14)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.7.0...v0.7.1)

**Closed issues:**

- Implement key prefixes as global config [\#15](https://github.com/dashersw/cote/issues/15)

## [v0.7.0](https://github.com/dashersw/cote/tree/v0.7.0) (2016-01-12)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.6.3...v0.7.0)

## [v0.6.3](https://github.com/dashersw/cote/tree/v0.6.3) (2015-12-01)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.6.2...v0.6.3)

## [v0.6.2](https://github.com/dashersw/cote/tree/v0.6.2) (2015-11-19)

[Full Changelog](https://github.com/dashersw/cote/compare/v0.6.1...v0.6.2)

## [v0.6.1](https://github.com/dashersw/cote/tree/v0.6.1) (2015-11-06)

[Full Changelog](https://github.com/dashersw/cote/compare/0.6.0...v0.6.1)

## [0.6.0](https://github.com/dashersw/cote/tree/0.6.0) (2015-05-06)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.10...0.6.0)

**Merged pull requests:**

- Put an upper limit to the node engine versions. [\#10](https://github.com/dashersw/cote/pull/10) ([mertdogar](https://github.com/mertdogar))

## [0.5.10](https://github.com/dashersw/cote/tree/0.5.10) (2015-03-26)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.9...0.5.10)

## [0.5.9](https://github.com/dashersw/cote/tree/0.5.9) (2015-03-26)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.8...0.5.9)

## [0.5.8](https://github.com/dashersw/cote/tree/0.5.8) (2015-03-26)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.7...0.5.8)

**Merged pull requests:**

- Update socket.io version from 0.9.14 to 1.0.6. [\#7](https://github.com/dashersw/cote/pull/7) ([mehmettamturk](https://github.com/mehmettamturk))
- Update benchmark, wait for socket connection to start testing [\#6](https://github.com/dashersw/cote/pull/6) ([mertcetin](https://github.com/mertcetin))
- Benchmarks [\#5](https://github.com/dashersw/cote/pull/5) ([mertcetin](https://github.com/mertcetin))

## [0.5.7](https://github.com/dashersw/cote/tree/0.5.7) (2014-04-26)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.6...0.5.7)

## [0.5.6](https://github.com/dashersw/cote/tree/0.5.6) (2014-04-24)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.5...0.5.6)

## [0.5.5](https://github.com/dashersw/cote/tree/0.5.5) (2014-04-21)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.4...0.5.5)

**Merged pull requests:**

- Average response time fix [\#4](https://github.com/dashersw/cote/pull/4) ([mertcetin](https://github.com/mertcetin))

## [0.5.4](https://github.com/dashersw/cote/tree/0.5.4) (2014-04-14)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.3...0.5.4)

**Merged pull requests:**

- Callbacks are called with the passed error value for error propagation [\#3](https://github.com/dashersw/cote/pull/3) ([mertcetin](https://github.com/mertcetin))

## [0.5.3](https://github.com/dashersw/cote/tree/0.5.3) (2014-04-14)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.2...0.5.3)

**Merged pull requests:**

- TimeBalancedRequester [\#2](https://github.com/dashersw/cote/pull/2) ([mertcetin](https://github.com/mertcetin))

## [0.5.2](https://github.com/dashersw/cote/tree/0.5.2) (2014-04-10)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.1...0.5.2)

## [0.5.1](https://github.com/dashersw/cote/tree/0.5.1) (2014-04-04)

[Full Changelog](https://github.com/dashersw/cote/compare/0.5.0...0.5.1)

## [0.5.0](https://github.com/dashersw/cote/tree/0.5.0) (2014-04-01)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.10...0.5.0)

**Merged pull requests:**

- TimeBalancedRequester [\#1](https://github.com/dashersw/cote/pull/1) ([mertcetin](https://github.com/mertcetin))

## [0.4.10](https://github.com/dashersw/cote/tree/0.4.10) (2014-03-27)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.9...0.4.10)

## [0.4.9](https://github.com/dashersw/cote/tree/0.4.9) (2014-03-25)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.8...0.4.9)

## [0.4.8](https://github.com/dashersw/cote/tree/0.4.8) (2014-03-25)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.7...0.4.8)

## [0.4.7](https://github.com/dashersw/cote/tree/0.4.7) (2014-03-24)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.6...0.4.7)

## [0.4.6](https://github.com/dashersw/cote/tree/0.4.6) (2014-02-09)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.5...0.4.6)

## [0.4.5](https://github.com/dashersw/cote/tree/0.4.5) (2014-01-22)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.4...0.4.5)

## [0.4.4](https://github.com/dashersw/cote/tree/0.4.4) (2014-01-22)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.3...0.4.4)

## [0.4.3](https://github.com/dashersw/cote/tree/0.4.3) (2013-05-20)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.2...0.4.3)

## [0.4.2](https://github.com/dashersw/cote/tree/0.4.2) (2013-05-20)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.1...0.4.2)

## [0.4.1](https://github.com/dashersw/cote/tree/0.4.1) (2013-05-17)

[Full Changelog](https://github.com/dashersw/cote/compare/0.4.0...0.4.1)

## [0.4.0](https://github.com/dashersw/cote/tree/0.4.0) (2013-05-17)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.10...0.4.0)

## [0.3.10](https://github.com/dashersw/cote/tree/0.3.10) (2013-05-16)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.9...0.3.10)

## [0.3.9](https://github.com/dashersw/cote/tree/0.3.9) (2013-05-16)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.8...0.3.9)

## [0.3.8](https://github.com/dashersw/cote/tree/0.3.8) (2013-05-05)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.7...0.3.8)

## [0.3.7](https://github.com/dashersw/cote/tree/0.3.7) (2013-05-04)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.6...0.3.7)

## [0.3.6](https://github.com/dashersw/cote/tree/0.3.6) (2013-05-04)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.5...0.3.6)

## [0.3.5](https://github.com/dashersw/cote/tree/0.3.5) (2013-05-03)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.4...0.3.5)

## [0.3.4](https://github.com/dashersw/cote/tree/0.3.4) (2013-05-03)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.3...0.3.4)

## [0.3.3](https://github.com/dashersw/cote/tree/0.3.3) (2013-05-03)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.2...0.3.3)

## [0.3.2](https://github.com/dashersw/cote/tree/0.3.2) (2013-05-03)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.1...0.3.2)

## [0.3.1](https://github.com/dashersw/cote/tree/0.3.1) (2013-05-02)

[Full Changelog](https://github.com/dashersw/cote/compare/0.3.0...0.3.1)

## [0.3.0](https://github.com/dashersw/cote/tree/0.3.0) (2013-05-02)

[Full Changelog](https://github.com/dashersw/cote/compare/0.2.0...0.3.0)

## [0.2.0](https://github.com/dashersw/cote/tree/0.2.0) (2013-04-30)

[Full Changelog](https://github.com/dashersw/cote/compare/0.1.0...0.2.0)

## [0.1.0](https://github.com/dashersw/cote/tree/0.1.0) (2013-04-28)

[Full Changelog](https://github.com/dashersw/cote/compare/b82acf036d12bedc41a8b364c69fc34c737d94b7...0.1.0)

\* _This Changelog was automatically generated by [github_changelog_generator](https://github.com/github-changelog-generator/github-changelog-generator)_
