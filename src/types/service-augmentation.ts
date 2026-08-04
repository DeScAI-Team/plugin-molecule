/**
 * Extends ElizaOS ServiceTypeRegistry with Molecule pipeline service type.
 * Import this module (or the services barrel) so TypeScript picks up the augmentation.
 */
declare module '@elizaos/core' {
  interface ServiceTypeRegistry {
    MOLECULE_PIPELINE: 'molecule-pipeline';
  }
}

export {};
