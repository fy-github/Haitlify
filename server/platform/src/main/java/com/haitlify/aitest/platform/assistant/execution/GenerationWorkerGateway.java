package com.haitlify.aitest.platform.assistant.execution;

/** Trusted one-shot host adapter. Fence the exact lease at every I/O boundary. */
public interface GenerationWorkerGateway extends WorkerPoolGateway {
    /** A positive turn acknowledgement alone is never evidence of a draft. */
    boolean generate(Lease lease);
}
