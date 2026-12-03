# Only calls npm scripts (spec 03 NFR-5): without make, run them directly.
.PHONY: test mutation load profile

test:
	npm run test:all

mutation:
	npm run mutation

# Spec 05: `make load` (TARGET=staging for the staging control run),
# `make profile`; OUT=<folder> is where the report goes (e.g.
# docs/perf/baseline), default the run folder under perf/out/.
load:
	npm run perf:load -- $(if $(TARGET),--target=$(TARGET)) $(if $(OUT),--out=$(OUT))

profile:
	npm run perf:profile -- $(if $(OUT),--out=$(OUT))
