// Thin WebAssembly binding over the unmodified HopsanCore + default component library.
//
// All physics lives in HopsanCore (compiled from hopsan-src/). This file only exposes a small
// C API that a browser Web Worker can call: load an .hmf model (XML string), initialize, step the
// simulation forward in chunks (for progress/abort), and read the logged variables.
// Structured data is returned as JSON strings; bulk numeric data via pointers into wasm memory.

#include "HopsanEssentials.h"
#include "ComponentSystem.h"
#include "Component.h"
#include "Port.h"
#include "Node.h"
#include "Parameters.h"
#include "CoreUtilities/HmfLoader.h"

#include <emscripten/emscripten.h>
#include <string>
#include <vector>
#include <cstdio>
#include <ctime>

using namespace hopsan;

namespace {

HopsanEssentials *gCore = nullptr;
ComponentSystem *gSystem = nullptr;
double gStartTime = 0, gStopTime = 1;
std::string gOut;                 // backing storage for returned strings
std::vector<double> gBuffer;      // backing storage for returned numeric vectors

// Logged variables of the current model (rebuilt after each simulation)
struct VarRef { Port *port; size_t dataId; std::string path; };
std::vector<VarRef> gVars;

HopsanEssentials &core() {
    if (!gCore) gCore = new HopsanEssentials();
    return *gCore;
}

void jsonStr(std::string &o, const char *s) {
    o += '"';
    for (; s && *s; ++s) {
        const unsigned char c = static_cast<unsigned char>(*s);
        switch (c) {
        case '"': o += "\\\""; break;
        case '\\': o += "\\\\"; break;
        case '\n': o += "\\n"; break;
        case '\r': o += "\\r"; break;
        case '\t': o += "\\t"; break;
        default:
            if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
            else o += static_cast<char>(c);
        }
    }
    o += '"';
}
void jsonStr(std::string &o, const HString &s) { jsonStr(o, s.c_str()); }
void jsonNum(std::string &o, double v) {
    if (v != v || v > 1e308 || v < -1e308) { o += "null"; return; }
    char b[40]; snprintf(b, sizeof b, "%.17g", v); o += b;
}

// Drain HopsanCore's message queue into a JSON array
void appendMessages(std::string &o) {
    o += '[';
    HString msg, type, tag;
    bool first = true;
    while (core().checkMessage() > 0) {
        core().getMessage(msg, type, tag);
        if (type == "debug") continue;
        if (!first) o += ',';
        first = false;
        o += "{\"type\":"; jsonStr(o, type);
        o += ",\"tag\":"; jsonStr(o, tag);
        o += ",\"text\":"; jsonStr(o, msg);
        o += '}';
    }
    o += ']';
}

void appendPortVars(std::string &o, Port *port) {
    o += '[';
    const std::vector<NodeDataDescription> *descs = port->getNodeDataDescriptions();
    if (descs) {
        bool first = true;
        for (const NodeDataDescription &d : *descs) {
            if (!first) o += ',';
            first = false;
            o += "{\"name\":"; jsonStr(o, d.name);
            o += ",\"short\":"; jsonStr(o, d.shortname);
            o += ",\"quantity\":"; jsonStr(o, d.quantity);
            o += ",\"unit\":"; jsonStr(o, d.unit);
            // Intensity/Flow mark the power variables (used for energy losses, as HopsanGUI's NodeInfo)
            o += ",\"varType\":"; jsonStr(o, nodeDataVariableTypeAsString(d.varType));
            o += ",\"id\":"; jsonNum(o, double(d.id));
            o += '}';
        }
    }
    o += ']';
}

void appendComponentInterface(std::string &o, Component *c) {
    o += "{\"type\":"; jsonStr(o, c->getTypeName());
    o += ",\"cqs\":"; jsonStr(o, c->getTypeCQSString());
    o += ",\"ports\":[";
    bool first = true;
    for (Port *p : c->getPortPtrVector()) {
        if (!first) o += ',';
        first = false;
        o += "{\"name\":"; jsonStr(o, p->getName());
        o += ",\"nodeType\":"; jsonStr(o, p->getNodeType());
        o += ",\"portType\":"; jsonStr(o, portTypeToString(p->getPortType()));
        o += ",\"description\":"; jsonStr(o, p->getDescription());
        o += ",\"vars\":"; appendPortVars(o, p);
        o += '}';
    }
    o += "],\"params\":[";
    first = true;
    const std::vector<ParameterEvaluator*> *params = c->getParametersVectorPtr();
    if (params) {
        for (const ParameterEvaluator *pe : *params) {
            if (!first) o += ',';
            first = false;
            o += "{\"name\":"; jsonStr(o, pe->getName());
            o += ",\"value\":"; jsonStr(o, pe->getValue());
            o += ",\"unit\":"; jsonStr(o, pe->getUnit());
            o += ",\"quantity\":"; jsonStr(o, pe->getQuantity());
            o += ",\"type\":"; jsonStr(o, pe->getType());
            o += ",\"description\":"; jsonStr(o, pe->getDescription());
            o += '}';
        }
    }
    o += "]}";
}

// Recursively collect every logged port variable, Hopsan-style path "Sys|Sub|Comp#Port#Var"
void collectVars(ComponentSystem *sys, const std::string &prefix) {
    for (Component *c : sys->getSubComponents()) {
        if (c->isComponentSystem()) {
            collectVars(static_cast<ComponentSystem*>(c), prefix + c->getName().c_str() + "|");
        }
        for (Port *p : c->getPortPtrVector()) {
            if (p->isMultiPort()) continue;   // sub-ports share data with their connected ports
            const std::vector<NodeDataDescription> *descs = p->getNodeDataDescriptions();
            if (!descs || !p->getLogDataVectorPtr()) continue;
            for (const NodeDataDescription &d : *descs) {
                gVars.push_back({p, d.id, prefix + c->getName().c_str() + "#" + p->getName().c_str() + "#" + d.name.c_str()});
            }
        }
    }
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char *hw_core_version() {
    gOut = core().getCoreVersion();
    return gOut.c_str();
}

// Interface (ports, variables, parameters with defaults) of every registered component type
EMSCRIPTEN_KEEPALIVE const char *hw_library_json() {
    gOut = "[";
    bool first = true;
    for (const HString &type : core().getRegisteredComponentTypes()) {
        Component *c = core().createComponent(type);
        if (!c) continue;
        if (!first) gOut += ',';
        first = false;
        appendComponentInterface(gOut, c);
        core().removeComponent(c);
    }
    gOut += "]";
    std::string discard; appendMessages(discard);
    return gOut.c_str();
}

// Load a model from .hmf XML text. Returns {ok, startTime, stopTime, timestep, messages}
EMSCRIPTEN_KEEPALIVE const char *hw_load_model(const char *xml) {
    if (gSystem) { core().removeComponent(gSystem); gSystem = nullptr; }
    gVars.clear();
    gSystem = core().loadHMFModel(xml, gStartTime, gStopTime);
    gOut = "{\"ok\":";
    gOut += gSystem ? "true" : "false";
    if (gSystem) {
        gOut += ",\"name\":"; jsonStr(gOut, gSystem->getName());
        gOut += ",\"startTime\":"; jsonNum(gOut, gStartTime);
        gOut += ",\"stopTime\":"; jsonNum(gOut, gStopTime);
        gOut += ",\"timestep\":"; jsonNum(gOut, gSystem->getDesiredTimeStep());
    }
    gOut += ",\"messages\":"; appendMessages(gOut);
    gOut += '}';
    return gOut.c_str();
}

// Set a parameter on a top-level component (or system parameter when comp is empty)
EMSCRIPTEN_KEEPALIVE int hw_set_parameter(const char *comp, const char *name, const char *value) {
    if (!gSystem) return 0;
    if (!comp || !*comp) return gSystem->setParameterValue(name, value) ? 1 : 0;
    Component *c = gSystem->getSubComponent(comp);
    return (c && c->setParameterValue(name, value)) ? 1 : 0;
}

// Check + initialize. Returns {ok, messages}
EMSCRIPTEN_KEEPALIVE const char *hw_initialize(double start, double stop, double timestep, int logSamples) {
    gOut = "{\"ok\":";
    bool ok = false;
    if (gSystem) {
        gStartTime = start; gStopTime = stop;
        if (timestep > 0) gSystem->setDesiredTimestep(timestep);
        gSystem->setNumLogSamples(size_t(logSamples > 0 ? logSamples : 2048));
        ok = gSystem->checkModelBeforeSimulation() && gSystem->initialize(start, stop);
    }
    gOut += ok ? "true" : "false";
    gOut += ",\"messages\":"; appendMessages(gOut);
    gOut += '}';
    return gOut.c_str();
}

// Advance the simulation up to time t (call repeatedly with increasing t). Returns 0 if aborted.
EMSCRIPTEN_KEEPALIVE int hw_simulate_to(double t) {
    if (!gSystem) return 0;
    gSystem->simulate(t);
    return gSystem->wasSimulationAborted() ? 0 : 1;
}

// Finalize and index the logged variables. Returns {ok, samples, vars:[{path,unit,quantity}], messages}
EMSCRIPTEN_KEEPALIVE const char *hw_finalize() {
    gOut = "{\"ok\":";
    gVars.clear();
    if (!gSystem) { gOut += "false,\"messages\":[]}"; return gOut.c_str(); }
    gSystem->finalize();
    collectVars(gSystem, "");
    gOut += gSystem->wasSimulationAborted() ? "false" : "true";
    gOut += ",\"samples\":"; jsonNum(gOut, double(gSystem->getNumActuallyLoggedSamples()));
    gOut += ",\"vars\":[";
    for (size_t i = 0; i < gVars.size(); ++i) {
        if (i) gOut += ',';
        const NodeDataDescription *d = gVars[i].port->getNodeDataDescription(gVars[i].dataId);
        gOut += "{\"path\":"; jsonStr(gOut, gVars[i].path.c_str());
        gOut += ",\"quantity\":"; jsonStr(gOut, d ? d->quantity : HString());
        gOut += ",\"unit\":"; jsonStr(gOut, d ? d->unit : HString());
        gOut += ",\"alias\":"; jsonStr(gOut, gVars[i].port->getVariableAlias(gVars[i].dataId));
        gOut += '}';
    }
    gOut += "],\"messages\":"; appendMessages(gOut);
    gOut += '}';
    return gOut.c_str();
}

EMSCRIPTEN_KEEPALIVE double hw_current_time() {
    return gSystem ? gSystem->getTime() : 0.0;
}

// Pointer to the logged time vector (length = samples)
EMSCRIPTEN_KEEPALIVE const double *hw_time_data() {
    gBuffer.clear();
    if (gSystem && gSystem->getLogTimeVector()) {
        const size_t n = gSystem->getNumActuallyLoggedSamples();
        gBuffer.assign(gSystem->getLogTimeVector()->begin(), gSystem->getLogTimeVector()->begin() + std::min(n, gSystem->getLogTimeVector()->size()));
    }
    return gBuffer.data();
}

// Pointer to the logged data of variable i (as listed by hw_finalize)
EMSCRIPTEN_KEEPALIVE const double *hw_var_data(int i) {
    gBuffer.clear();
    if (!gSystem || i < 0 || size_t(i) >= gVars.size()) return nullptr;
    const std::vector<std::vector<double>> *log = gVars[i].port->getLogDataVectorPtr();
    if (!log) return nullptr;
    const size_t n = std::min(gSystem->getNumActuallyLoggedSamples(), log->size());
    gBuffer.resize(n);
    for (size_t t = 0; t < n; ++t) gBuffer[t] = (*log)[t][gVars[i].dataId];
    return gBuffer.data();
}

// ---- Live node access (real-time animation): register node variables after initialize,
// then read them all / write inputs between hw_simulate_to calls. ----
std::vector<double*> gNodes;
std::vector<double> gNodeValues;

EMSCRIPTEN_KEEPALIVE void hw_nodes_clear() { gNodes.clear(); }

// Register "Sub|Comp" + port + variable name; returns its index, or -1 if not found
EMSCRIPTEN_KEEPALIVE int hw_node(const char *path, const char *port, const char *name) {
    if (!gSystem) return -1;
    HVector<HString> parts = HString(path).split('|');
    ComponentSystem *sys = gSystem;
    for (size_t i = 0; i + 1 < parts.size() && sys; ++i) sys = sys->getSubComponentSystem(parts[i]);
    Component *c = sys ? sys->getSubComponent(parts.last()) : nullptr;
    Port *p = c ? c->getPort(port) : nullptr;
    if (!p) return -1;
    const int id = p->getNodeDataIdFromName(name);
    double *ptr = id < 0 ? nullptr : p->getNodeDataPtr(size_t(id));
    if (!ptr) return -1;
    gNodes.push_back(ptr);
    return int(gNodes.size() - 1);
}

EMSCRIPTEN_KEEPALIVE const double *hw_node_values() {
    gNodeValues.resize(gNodes.size());
    for (size_t i = 0; i < gNodes.size(); ++i) gNodeValues[i] = *gNodes[i];
    return gNodeValues.data();
}

EMSCRIPTEN_KEEPALIVE void hw_set_node(int i, double value) {
    if (i >= 0 && size_t(i) < gNodes.size()) *gNodes[i] = value;
}

// HopsanCore measures component simulation times with clock_gettime(CLOCK_REALTIME) (its only use).
// Emscripten's realtime clock has millisecond resolution, so route it to the high-resolution
// monotonic clock (performance.now); only time differences are used. Linked with --wrap=clock_gettime.
extern "C" int __real_clock_gettime(clockid_t id, struct timespec *ts);
extern "C" int __wrap_clock_gettime(clockid_t id, struct timespec *ts) {
    return __real_clock_gettime(id == CLOCK_REALTIME ? CLOCK_MONOTONIC : id, ts);
}

// Per-component simulation time over nSteps (as HopsanGUI's "Measure Simulation Times",
// CoreSystemAccess::measureSimulationTime). Returns {ok, components: [{name, type, cqs, ms}], messages}
EMSCRIPTEN_KEEPALIVE const char *hw_measure_times(int nSteps) {
    gOut = "{\"ok\":";
    bool ok = gSystem && gSystem->checkModelBeforeSimulation() && gSystem->initialize(0, 10) &&
              gSystem->simulateAndMeasureTime(size_t(nSteps > 0 ? nSteps : 5));
    if (gSystem) gSystem->finalize();
    gOut += ok ? "true" : "false";
    gOut += ",\"components\":[";
    if (ok) {
        bool first = true;
        for (const HString &name : gSystem->getSubComponentNames()) {
            Component *c = gSystem->getSubComponent(name);
            if (!first) gOut += ',';
            first = false;
            gOut += "{\"name\":"; jsonStr(gOut, name);
            gOut += ",\"type\":"; jsonStr(gOut, c->getTypeName());
            gOut += ",\"cqs\":"; jsonStr(gOut, c->getTypeCQSString());
            gOut += ",\"ms\":"; jsonNum(gOut, c->getMeasuredTime());
            gOut += '}';
        }
    }
    gOut += "],\"messages\":"; appendMessages(gOut);
    gOut += '}';
    return gOut.c_str();
}

// Apply a Hopsan parameter file (.hpf, in the virtual file system) to the loaded model with
// HopsanCore's own reader (as HopsanGUI's "Load Model Parameters"). Returns the number updated.
EMSCRIPTEN_KEEPALIVE int hw_load_parameter_file(const char *path) {
    if (!gSystem) return -1;
    return int(loadHopsanParameterFile(path, core().getCoreMessageHandler(), gSystem));
}

EMSCRIPTEN_KEEPALIVE const char *hw_messages_json() {
    gOut.clear();
    appendMessages(gOut);
    return gOut.c_str();
}

} // extern "C"
