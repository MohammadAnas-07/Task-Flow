import LoadingSpinner from './LoadingSpinner';

// Suspense fallback for lazy routes; real loaders come in Chunk 27.
export default function PageFallback() {
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <LoadingSpinner size="lg" />
    </div>
  );
}
