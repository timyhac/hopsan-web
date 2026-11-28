// Hopsan's extension and example component libraries, compiled into the wasm module.
//
// On the desktop these are shared libraries that HopsanCore loads with dlopen and initialises by
// calling their exported register_contents(). A browser cannot load native shared libraries, so the
// libraries' own (unmodified) .cpp files are compiled in, and their register_contents() functions
// are called from HopsanCore's existing static-registration hook, register_extra_components()
// (enabled with -DHOPSAN_INTERNAL_EXTRACOMPONENTS). HopsanGenerator uses the same hook when it
// exports models as standalone executables and FMUs.
//
// Every library exports the same symbol names, so build.mjs renames them per library on the
// command line (-Dregister_contents=register_contents_<lib>, likewise get_hopsan_info).

#include "ComponentEssentials.h"

extern "C" void register_contents_extensionlibrary(hopsan::ComponentFactory *, hopsan::NodeFactory *);
extern "C" void register_contents_examplecomponentlib(hopsan::ComponentFactory *, hopsan::NodeFactory *);

namespace hopsan {
void register_extra_components(ComponentFactory *pComponentFactory) {
    // Neither library registers custom nodes (their pNodeFactory argument is unused)
    register_contents_extensionlibrary(pComponentFactory, nullptr);
    register_contents_examplecomponentlib(pComponentFactory, nullptr);
}
} // namespace hopsan
