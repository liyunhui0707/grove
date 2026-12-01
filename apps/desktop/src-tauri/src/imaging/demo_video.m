#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreVideo/CoreVideo.h>
#import <math.h>

// A four-second sunrise drawn from geometry. No camera, media files or network
// input.
static BOOL drawFrame(CVPixelBufferRef pixels, CGFloat progress) {
  if (CVPixelBufferLockBaseAddress(pixels, 0) != kCVReturnSuccess)
    return NO;
  size_t width = CVPixelBufferGetWidth(pixels),
         height = CVPixelBufferGetHeight(pixels);
  CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
  CGContextRef ctx = CGBitmapContextCreate(
      CVPixelBufferGetBaseAddress(pixels), width, height, 8,
      CVPixelBufferGetBytesPerRow(pixels), space,
      kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst);
  CGColorSpaceRelease(space);
  if (ctx) {
    CGContextScaleCTM(ctx, width, height);
    CGContextSetRGBFillColor(ctx, .75 + .09 * progress, .82, .80, 1);
    CGContextFillRect(ctx, CGRectMake(0, 0, 1, 1));
    CGContextSetRGBFillColor(ctx, 1, .91, .66, 1);
    CGContextFillEllipseInRect(ctx, CGRectMake(.59 + .08 * progress,
                                               .43 + .29 * progress, .10,
                                               .10 * width / height));
    for (int ridge = 0; ridge < 3; ridge++) {
      CGContextSetRGBFillColor(ctx, .44 - .11 * ridge, .58 - .11 * ridge,
                               .55 - .11 * ridge, 1);
      CGContextBeginPath(ctx);
      CGContextMoveToPoint(ctx, 0, 0);
      for (int x = 0; x <= 100; x++) {
        CGFloat fx = x / 100.0, phase = fx * 7 + ridge * 1.9 + .16 * progress;
        CGContextAddLineToPoint(ctx, fx,
                                .47 - .135 * ridge + .084 * sin(phase) +
                                    .021 * sin(phase * 2.7));
      }
      CGContextAddLineToPoint(ctx, 1, 0);
      CGContextClosePath(ctx);
      CGContextFillPath(ctx);
    }
    CGContextRelease(ctx);
  }
  CVPixelBufferUnlockBaseAddress(pixels, 0);
  return ctx != NULL;
}

bool grove_demo_movie(const char *path) {
  @autoreleasepool {
    NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path
                                                isDirectory:NO
                                              relativeToURL:nil];
    AVAssetWriter *writer = [[AVAssetWriter alloc] initWithURL:url
                                                      fileType:AVFileTypeMPEG4
                                                         error:nil];
    NSDictionary *settings = @{
      AVVideoCodecKey : AVVideoCodecTypeH264,
      AVVideoWidthKey : @480,
      AVVideoHeightKey : @270
    };
    AVAssetWriterInput *input =
        [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo
                                           outputSettings:settings];
    NSDictionary *attributes = @{
      (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
      (id)kCVPixelBufferWidthKey : @480,
      (id)kCVPixelBufferHeightKey : @270,
      (id)kCVPixelBufferCGBitmapContextCompatibilityKey : @YES
    };
    AVAssetWriterInputPixelBufferAdaptor *frames =
        [AVAssetWriterInputPixelBufferAdaptor
            assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input
                                       sourcePixelBufferAttributes:attributes];
    if (![writer canAddInput:input])
      return false;
    [writer addInput:input];
    if (![writer startWriting])
      return false;
    [writer startSessionAtSourceTime:kCMTimeZero];
    CFAbsoluteTime deadline = CFAbsoluteTimeGetCurrent() + 15;
    for (int i = 0; i < 96; i++) {
      while (!input.readyForMoreMediaData &&
             writer.status == AVAssetWriterStatusWriting &&
             CFAbsoluteTimeGetCurrent() < deadline)
        [NSThread sleepForTimeInterval:.005];
      CVPixelBufferRef buffer = NULL;
      BOOL ok =
          input.readyForMoreMediaData && frames.pixelBufferPool &&
          CVPixelBufferPoolCreatePixelBuffer(NULL, frames.pixelBufferPool,
                                             &buffer) == kCVReturnSuccess &&
          drawFrame(buffer, i / 95.0) &&
          [frames appendPixelBuffer:buffer
               withPresentationTime:CMTimeMake(i, 24)];
      if (buffer)
        CVPixelBufferRelease(buffer);
      if (!ok) {
        [writer cancelWriting];
        return false;
      }
    }
    [input markAsFinished];
    [writer endSessionAtSourceTime:CMTimeMake(96, 24)];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{
      dispatch_semaphore_signal(done);
    }];
    if (dispatch_semaphore_wait(
            done, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC))) {
      [writer cancelWriting];
      return false;
    }
    return writer.status == AVAssetWriterStatusCompleted;
  }
}
