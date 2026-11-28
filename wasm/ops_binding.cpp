// Optimization with Hopsan's own Ops library (unmodified, compiled into the same wasm module).
// The algorithms run in C++; each candidate is scored by JavaScript (Module.onOptEvaluate), which
// sets the model parameters, simulates with HopsanCore in this same module and computes the
// objective as HopsanGUI does. Settings use the names of HCOM's "opt set" (HopsanGUI's
// OptimizationHandler::setOptionValue), applied through the same Ops setters.

#include "OpsWorker.h"
#include "OpsEvaluator.h"
#include "OpsMessageHandler.h"
#include "OpsWorkerNelderMead.h"
#include "OpsWorkerComplexRF.h"
#include "OpsWorkerComplexRFP.h"
#include "OpsWorkerParticleSwarm.h"
#include "OpsWorkerDifferentialEvolution.h"
#include "OpsWorkerGenetic.h"
#include "OpsWorkerParameterSweep.h"
#include "OpsWorkerControlledRandomSearch.h"
#include "OpsWorkerComplexBurmen.h"

#include <emscripten/emscripten.h>
#include <cstdlib>
#include <string>

// JS callbacks (provided by the worker): score candidate idx; report a completed step
EM_JS(double, js_opt_evaluate, (int idx), { return Module.onOptEvaluate(idx); });
EM_JS(int, js_opt_step, (int step), { return Module.onOptStep ? (Module.onOptStep(step) ? 1 : 0) : 1; });

namespace {

class JsEvaluator : public Ops::Evaluator {
public:
    void evaluateCandidate(size_t idx) override {
        mpWorker->setCandidateObjectiveValue(idx, js_opt_evaluate(int(idx)));
    }
};

class JsMessages : public Ops::MessageHandler {
public:
    std::string log;
    void printMessage(const char *msg) override { log += msg; log += '\n'; }
    void stepCompleted(size_t step) override {
        if (!js_opt_step(int(step))) setAborted(true);   // the page asked to stop
    }
};

JsEvaluator *gEvaluator = nullptr;
JsMessages *gMessages = nullptr;
Ops::Worker *gWorker = nullptr;
std::string gOpsOut;

void reset() {
    delete gWorker; gWorker = nullptr;
    delete gEvaluator; gEvaluator = nullptr;
    delete gMessages; gMessages = nullptr;
}

} // namespace

extern "C" {

// Algorithm names as in HCOM: neldermead, complexrf, complexrfp, particleswarm, differentialevolution,
// genetic, parametersweep, controlledrandomsearch, complexburmen. Returns 1 on success.
EMSCRIPTEN_KEEPALIVE int hw_opt_create(const char *algorithm) {
    reset();
    gEvaluator = new JsEvaluator();
    gMessages = new JsMessages();
    const std::string a(algorithm);
    if (a == "neldermead" || a == "simplex") gWorker = new Ops::WorkerNelderMead(gEvaluator, gMessages);
    else if (a == "complexrf") gWorker = new Ops::WorkerComplexRF(gEvaluator, gMessages);
    else if (a == "complexrfp") gWorker = new Ops::WorkerComplexRFP(gEvaluator, gMessages);
    else if (a == "particleswarm") gWorker = new Ops::WorkerParticleSwarm(gEvaluator, gMessages);
    else if (a == "differentialevolution") gWorker = new Ops::WorkerDifferentialEvolution(gEvaluator, gMessages);
    else if (a == "genetic") gWorker = new Ops::WorkerGenetic(gEvaluator, gMessages);
    else if (a == "parametersweep") gWorker = new Ops::WorkerParameterSweep(gEvaluator, gMessages);
    else if (a == "controlledrandomsearch") gWorker = new Ops::WorkerControlledRandomSearch(gEvaluator, gMessages);
    else if (a == "complexburmen") gWorker = new Ops::WorkerComplexBurmen(gEvaluator, gMessages);
    if (!gWorker) { reset(); return 0; }
    gEvaluator->setWorker(gWorker);
    return 1;
}

// Setting by HCOM "opt set" name (as OptimizationHandler::setOptionValue). Returns 1 if applied.
EMSCRIPTEN_KEEPALIVE int hw_opt_set(const char *name, const char *value) {
    if (!gWorker) return 0;
    const std::string n(name), v(value);
    const double d = std::atof(value);
    if (n == "npoints") gWorker->setNumberOfPoints(size_t(d));
    else if (n == "nparams") gWorker->setNumberOfParameters(size_t(d));
    else if (n == "partol") gWorker->setTolerance(d);
    else if (n == "maxevals") gWorker->setMaxNumberOfIterations(size_t(d));
    else if (n == "nmodels") gWorker->setNumberOfCandidates(size_t(d));
    else if (n == "sampling") gWorker->setSamplingMethod(v == "latinhypercube" ? Ops::SamplingLatinHypercube : Ops::SamplingRandom);
    else if (auto w = dynamic_cast<Ops::WorkerComplexRFP*>(gWorker)) {
        if (n == "alpha") w->setReflectionFactor(d);
        else if (n == "beta") w->setRandomFactor(d);
        else if (n == "gamma") w->setForgettingFactor(d);
        else if (n == "npredictions") w->setNumberOfPredictions(size_t(d));
        else if (n == "nretractions") w->setNumberOfRetractions(size_t(d));
        else if (n == "alphamin") w->setMinimumReflectionFactor(d);
        else if (n == "alphamax") w->setMaximumReflectionFactor(d);
        else if (n == "parallelmethod") w->setParallelMethod(v == "multidirection" ? Ops::MultiDirection : v == "multidistance" ? Ops::MultiDistance : Ops::TaskPrediction);
        else return 0;
    }
    else if (auto w = dynamic_cast<Ops::WorkerComplexRF*>(gWorker)) {
        if (n == "alpha") w->setReflectionFactor(d);
        else if (n == "beta") w->setRandomFactor(d);
        else if (n == "gamma") w->setForgettingFactor(d);
        else return 0;
    }
    else if (auto w = dynamic_cast<Ops::WorkerNelderMead*>(gWorker)) {
        if (n == "alpha") w->setReflectionFactor(d);
        else if (n == "gamma") w->setExpansionFactor(d);
        else if (n == "rho") w->setContractionFactor(d);
        else if (n == "sigma") w->setReductionFactor(d);
        else return 0;
    }
    else if (auto w = dynamic_cast<Ops::WorkerParticleSwarm*>(gWorker)) {
        if (n == "omega1") w->setOmega1(d);
        else if (n == "omega2") w->setOmega2(d);
        else if (n == "c1") w->setC1(d);
        else if (n == "c2") w->setC2(d);
        else if (n == "vmax") w->setVmax(d);
        else return 0;
    }
    else if (auto w = dynamic_cast<Ops::WorkerDifferentialEvolution*>(gWorker)) {
        if (n == "F") w->setDifferentialWeight(d);
        else if (n == "CR") w->setCrossoverProbability(d);
        else return 0;
    }
    else if (auto w = dynamic_cast<Ops::WorkerGenetic*>(gWorker)) {
        if (n == "CP") w->setCrossoverProbability(d);
        else if (n == "MP") w->setMutationProbability(d);
        else if (n == "elites") w->setNumberOfElites(size_t(d));
        else return 0;
    }
    else return 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE void hw_opt_limits(int idx, double min, double max) {
    if (gWorker) gWorker->setParameterLimits(size_t(idx), min, max);
}

// Value of parameter k of candidate idx (for the JS evaluator)
EMSCRIPTEN_KEEPALIVE double hw_opt_candidate(int idx, int k) {
    return gWorker ? gWorker->getCandidateParameter(size_t(idx), size_t(k)) : 0.0;
}

EMSCRIPTEN_KEEPALIVE int hw_opt_candidates() { return gWorker ? int(gWorker->getNumberOfCandidates()) : 0; }

// Run to convergence (or maxevals / abort). Returns a JSON summary with the best point.
EMSCRIPTEN_KEEPALIVE const char *hw_opt_run() {
    if (!gWorker) return "{\"ok\":false}";
    gWorker->initialize();
    gWorker->run();
    gWorker->finalize();
    gWorker->calculateBestAndWorstId();
    const size_t best = gWorker->getBestId();
    char num[40];
    gOpsOut = "{\"ok\":true,\"aborted\":";
    gOpsOut += gMessages->aborted() ? "true" : "false";
    std::snprintf(num, sizeof num, ",\"bestObjective\":%.17g", gWorker->getObjectiveValue(best));
    gOpsOut += num;
    gOpsOut += ",\"best\":[";
    for (size_t k = 0; k < gWorker->getNumberOfParameters(); ++k) {
        std::snprintf(num, sizeof num, "%s%.17g", k ? "," : "", gWorker->getParameter(best, k));
        gOpsOut += num;
    }
    gOpsOut += "],\"log\":\"";
    for (char c : gMessages->log) {
        if (c == '"' || c == '\\') { gOpsOut += '\\'; gOpsOut += c; }
        else if (c == '\n') gOpsOut += "\\n";
        else if (static_cast<unsigned char>(c) >= 0x20) gOpsOut += c;
    }
    gOpsOut += "\"}";
    return gOpsOut.c_str();
}

} // extern "C"
