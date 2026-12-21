# HTTP / GraphQL API layer

The API layer in [src/Api](../src/Api) reproduces a model-like experience, but over HTTP.

### Main classes

- `Api`
- `ApiModel`
- `ApiAdapter`
- `createAdapter()`
- `ApiGraphQL`
- `MockAdapter`
- `InterceptorManager`
- `ApiCache`
- `ApiValidator`
- `ApiPaginator`
- `ApiQueryBuilder`

### REST capabilities

- CRUD through `find`, `findOrFail`, `all`, `get`, `create`, `save`, `destroy`
- HTTP query builder with `where`, `orWhere`, `whereIn`, `whereNull`, `orderBy`, `limit`, `offset`, `with`, `select`
- page/cursor/offset pagination and async iteration
- `bearer`, `basic`, `apiKey`, `cookie`, `oauth2`, and `dynamicHeaders` auth
- request logs and `toRequest()` for debugging without sending
- upload with progress when `XMLHttpRequest` is available
- payload / response validation
- typed error hierarchy (`ApiError`, `ApiValidationError`, `ApiRateLimitError`, and others)

### Cache, offline, realtime, and tests

The package also adds:

- cache strategies: cache-first, network-first, stale-while-revalidate, cache-only, network-only
- stores: memory, localStorage, sessionStorage
- offline queue through `MutationQueue`
- offline storage wrappers
- watchers / event stream / websocket
- a complete mock adapter for tests
- request / response interceptors, retry, and circuit breaker

Related suites are visible in:

- [tests/ApiLayer.test.js](../tests/ApiLayer.test.js)
- [tests/ApiLayerIntegration.test.js](../tests/ApiLayerIntegration.test.js)
- [tests/ApiCache.test.js](../tests/ApiCache.test.js)
- [tests/ApiOffline.test.js](../tests/ApiOffline.test.js)
- [tests/ApiInterceptors.test.js](../tests/ApiInterceptors.test.js)
- [tests/ApiGraphQL.test.js](../tests/ApiGraphQL.test.js)
- [tests/ApiValidation.test.js](../tests/ApiValidation.test.js)
- [tests/ApiPagination.test.js](../tests/ApiPagination.test.js)
- [tests/ApiMock.test.js](../tests/ApiMock.test.js)

## API spec import and diff

The package also provides a pipeline for generating API models from specs or reference documentation.

### `outlet api import`

Targeted command for:

- OpenAPI / Swagger
- Postman Collection
- GraphQL introspection
- RAML
- API Blueprint
- extraction from reference documentation through `--doc`

Notable options visible in [bin/api/import.js](../bin/api/import.js):

- `--spec <path|url>`
- `--doc <path|url>`
- `--output <dir>`
- `--lang js|ts`
- `--auth bearer|basic|apiKey|oauth2`
- `--strategy tag|resource`
- `--format auto|openapi|postman|raml|apiblueprint|graphql`
- `--max-depth <n>`
- `--include-official-subdomains true|false`
- `--run-delta`

The pipeline also handles execution artifacts such as snapshots, run deltas, and coverage diagnostics.

### `outlet api diff`

Compares an OpenAPI spec with a directory of generated models:

- detects missing models
- detects extra models
- compares endpoints
- compares `fillable` fields

---

[← Documentation index](README.md)
