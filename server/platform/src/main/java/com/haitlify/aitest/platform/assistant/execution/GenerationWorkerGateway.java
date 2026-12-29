package com.haitlify.aitest.platform.assistant.execution;

/** Trusted one-shot host adapter. Fence the exact lease at every I/O boundary. */
public interface GenerationWorkerGateway extends WorkerPoolGateway {
    /** A committed cleanup, never a replacement for the live unit lock. */
    record Checkpoint(String unit, String image, long lease, String owner, String epoch,
                      String digest, String container) {}

    default boolean requiresCheckpoint() { return false; }
    default boolean ready(Checkpoint previous, String owner) { return false; }

    /** A positive turn acknowledgement alone is never evidence of a draft. */
    boolean generate(Lease lease);

    /** A revoke ACK alone never releases a slot. Only a verifier-backed transport can opt in. */
    default java.util.Optional<WorkerCleanupReceiptService.CleanupReceipt> deletionEvidence(Lease lease, String epoch) {
        return java.util.Optional.empty();
    }

    default WorkerCleanupReceiptService.VerificationResult verifyDeletion(
            Lease lease, WorkerCleanupReceiptService.CleanupReceipt receipt) {
        return WorkerCleanupReceiptService.VerificationResult.UNKNOWN;
    }
}
