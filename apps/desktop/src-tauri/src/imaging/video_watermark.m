#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreImage/CoreImage.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static AVURLAsset *movie(const char *path) {
  return [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:@(path)]
                             options:@{
                               AVURLAssetReferenceRestrictionsKey :
                                   @(AVAssetReferenceRestrictionForbidAll)
                             }];
}

static char *jsonResult(NSDictionary *dict) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:dict
                                                 options:0
                                                   error:nil];
  return strdup(
      [[[NSString alloc] initWithData:data
                             encoding:NSUTF8StringEncoding] UTF8String]
          ?: "{}");
}

static NSString *movieCreationTime(AVAsset *asset, NSArray<AVMetadataItem *> *metadata) {
  AVMetadataItem *created =
      [AVMetadataItem metadataItemsFromArray:metadata
                        filteredByIdentifier:AVMetadataIdentifierQuickTimeMetadataCreationDate].firstObject;
  if (created.stringValue.length >= 10)
    return created.stringValue;
  NSDate *date = asset.creationDate.dateValue;
  if (!date) return nil;
  NSISO8601DateFormatter *format = [NSISO8601DateFormatter new];
  return [format stringFromDate:date];
}

char *grove_movie_creation_time(const char *path) {
  @autoreleasepool {
    AVAsset *asset = movie(path);
    NSString *value = movieCreationTime(asset, [asset metadataForFormat:AVMetadataFormatQuickTimeMetadata]);
    return value ? strdup(value.UTF8String) : NULL;
  }
}

char *grove_movie_metadata(const char *path) {
  @autoreleasepool {
    AVAsset *asset = movie(path);
    AVAssetTrack *track =
        [asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
    if (!track || !asset.exportable)
      return jsonResult(@{@"error" : @"系统无法解码或导出此录像"});
    CGRect bounds = CGRectApplyAffineTransform(
        (CGRect){CGPointZero, track.naturalSize}, track.preferredTransform);
    NSMutableDictionary *info = [@{
      @"width" : @(llround(bounds.size.width)),
      @"height" : @(llround(bounds.size.height))
    } mutableCopy];
    NSMutableArray *metadata = [asset.commonMetadata mutableCopy];
    for (AVMetadataFormat format in asset.availableMetadataFormats)
      [metadata addObjectsFromArray:[asset metadataForFormat:format]];
    NSString *created = movieCreationTime(asset, metadata);
    if (created.length >= 10)
      info[@"date"] = [created substringToIndex:10];
    NSString *location =
        [AVMetadataItem
            metadataItemsFromArray:metadata
              filteredByIdentifier:
                  AVMetadataIdentifierQuickTimeMetadataLocationISO6709]
            .firstObject.stringValue;
    if (!location)
      location = [AVMetadataItem
                     metadataItemsFromArray:metadata
                       filteredByIdentifier:
                           AVMetadataIdentifierQuickTimeUserDataLocationISO6709]
                     .firstObject.stringValue;
    double lat, lon;
    if (location && sscanf(location.UTF8String, "%lf%lf", &lat, &lon) == 2 &&
        isfinite(lat) && isfinite(lon)) {
      info[@"lat"] = @(lat);
      info[@"lon"] = @(lon);
    }
    return jsonResult(info);
  }
}

// Both the preview poster and every encoded frame use this same rasterized
// caption.
static CIImage *stamp(NSDictionary *style, CGSize frame) {
  NSString *text = style[@"text"];
  if (!text.length)
    return nil;
  CGFloat shortEdge = MIN(frame.width, frame.height);
  CGFloat margin = shortEdge * [style[@"marginPercent"] doubleValue] / 100;
  CGFloat size = MAX(4, shortEdge * [style[@"sizePercent"] doubleValue] / 100);
  unsigned color = 0;
  [[NSScanner scannerWithString:[style[@"color"] substringFromIndex:1]]
      scanHexInt:&color];
  NSColor *ink = [NSColor colorWithSRGBRed:((color >> 16) & 255) / 255.
                                     green:((color >> 8) & 255) / 255.
                                      blue:(color & 255) / 255.
                                     alpha:[style[@"opacity"] doubleValue]];
  NSFont *font = [style[@"font"] isEqual:@"serif"]
                     ? [NSFont fontWithName:@"Songti SC" size:size]
                     : [NSFont systemFontOfSize:size];
  NSMutableDictionary *attrs = [@{
    NSFontAttributeName : font ?: [NSFont systemFontOfSize:size],
    NSForegroundColorAttributeName : ink
  } mutableCopy];
  if ([style[@"shadow"] boolValue]) {
    NSShadow *shadow = [NSShadow new];
    shadow.shadowColor = [NSColor colorWithWhite:0 alpha:.8];
    shadow.shadowBlurRadius = MAX(1, size * .08);
    shadow.shadowOffset = NSMakeSize(0, -1);
    attrs[NSShadowAttributeName] = shadow;
  }
  CIFilter *generator =
      [CIFilter filterWithName:@"CIAttributedTextImageGenerator"];
  [generator setValue:[[NSAttributedString alloc] initWithString:text
                                                      attributes:attrs]
               forKey:@"inputText"];
  CIImage *image = generator.outputImage;
  if (!image || CGRectIsEmpty(image.extent))
    return nil;
  CGFloat fit =
      MIN(1, (frame.width - 2 * margin) / CGRectGetWidth(image.extent));
  image = [image imageByApplyingTransform:CGAffineTransformMakeScale(fit, fit)];
  return [image
      imageByApplyingTransform:CGAffineTransformMakeTranslation(
                                   frame.width - margin -
                                       CGRectGetMaxX(image.extent),
                                   margin - CGRectGetMinY(image.extent))];
}

typedef bool (*CancelCheck)(const void *);
char *grove_movie_render(const char *path, const char *output,
                         const char *options, bool preview,
                         CancelCheck cancelled, const void *context) {
  @autoreleasepool {
    NSDictionary *style = [NSJSONSerialization
        JSONObjectWithData:[@(options) dataUsingEncoding:NSUTF8StringEncoding]
                   options:0
                     error:nil];
    AVAsset *asset = movie(path);
    CGSize frame = CGSizeMake([style[@"width"] doubleValue],
                              [style[@"height"] doubleValue]);
    CIImage *overlay = stamp(style, frame);
    if ([style[@"text"] length] && !overlay)
      return strdup("系统无法绘制水印");
    AVMutableVideoComposition *composition = [AVMutableVideoComposition
           videoCompositionWithAsset:asset
        applyingCIFiltersWithHandler:^(
            AVAsynchronousCIImageFilteringRequest *request) {
          CIImage *image = request.sourceImage;
          if (overlay)
            image = [[overlay imageByCompositingOverImage:image]
                imageByCroppingToRect:image.extent];
          [request finishWithImage:image context:nil];
        }];
    NSURL *url = [NSURL fileURLWithPath:@(output)];
    if (preview) {
      AVAssetImageGenerator *generator =
          [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
      generator.videoComposition = composition;
      generator.maximumSize = CGSizeMake(1280, 1280);
      NSError *error = nil;
      CGImageRef image = [generator
          copyCGImageAtTime:CMTimeMakeWithSeconds(
                                MIN(.3, CMTimeGetSeconds(asset.duration) / 2),
                                600)
                 actualTime:nil
                      error:&error];
      if (!image)
        return strdup(error.localizedDescription.UTF8String ?: "无法预览录像");
      NSBitmapImageRep *bitmap =
          [[NSBitmapImageRep alloc] initWithCGImage:image];
      CGImageRelease(image);
      NSData *jpeg = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG
                                          properties:@{
                                            NSImageCompressionFactor : @.9
                                          }];
      if (![jpeg writeToURL:url
                    options:NSDataWritingWithoutOverwriting
                      error:&error])
        return strdup(error.localizedDescription.UTF8String ?: "无法写入预览");
      return NULL;
    }
    AVAssetExportSession *session = [[AVAssetExportSession alloc]
        initWithAsset:asset
           presetName:AVAssetExportPresetHighestQuality];
    if (![session.supportedFileTypes containsObject:AVFileTypeMPEG4])
      return strdup("系统不支持将此录像导出为 MP4");
    session.videoComposition = composition;
    session.outputURL = url;
    session.outputFileType = AVFileTypeMPEG4;
    session.metadata = @[];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [session exportAsynchronouslyWithCompletionHandler:^{
      dispatch_semaphore_signal(done);
    }];
    while (dispatch_semaphore_wait(
        done, dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC))) {
      if (cancelled(context))
        [session cancelExport];
    }
    if (session.status != AVAssetExportSessionStatusCompleted)
      return strdup(session.error.localizedDescription.UTF8String
                        ?: "视频导出已停止");
    AVAsset *result = movie(output);
    AVAssetTrack *picture =
        [result tracksWithMediaType:AVMediaTypeVideo].firstObject;
    CGRect extent = CGRectApplyAffineTransform(
        (CGRect){CGPointZero, picture.naturalSize}, picture.preferredTransform);
    double sourceDuration = CMTimeGetSeconds(asset.duration),
           resultDuration = CMTimeGetSeconds(result.duration);
    if (!picture || !isfinite(resultDuration) ||
        fabs(sourceDuration - resultDuration) > .25 ||
        fabs(extent.size.width - frame.width) > 1 ||
        fabs(extent.size.height - frame.height) > 1 ||

        ([asset tracksWithMediaType:AVMediaTypeAudio].count &&
         ![result tracksWithMediaType:AVMediaTypeAudio].count))
      return strdup("成品的尺寸、时长或音轨与原录像不符");
    return NULL;
  }
}
