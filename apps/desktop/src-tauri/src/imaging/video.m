#import <AVKit/AVKit.h>
#import <AppKit/AppKit.h>

#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static AVURLAsset *localAsset(NSURL *url) {
  return [AVURLAsset URLAssetWithURL:url
                             options:@{
                               AVURLAssetReferenceRestrictionsKey :
                                   @(AVAssetReferenceRestrictionForbidAll)
                             }];
}
unsigned char *grove_video_card(const char *path, double *seconds,
                                size_t *length) {
  @autoreleasepool {
    NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path
                                                isDirectory:NO
                                              relativeToURL:nil];
    AVURLAsset *asset = localAsset(url);
    double duration = CMTimeGetSeconds(asset.duration);
    *seconds = isfinite(duration) && duration > 0 ? duration : 0;
    AVAssetImageGenerator *gen =
        [[AVAssetImageGenerator alloc] initWithAsset:asset];
    gen.maximumSize = CGSizeMake(400, 250);
    gen.appliesPreferredTrackTransform = YES;
    CGImageRef frame = [gen
        copyCGImageAtTime:CMTimeMakeWithSeconds(MIN(0.3, *seconds / 2), 600)
               actualTime:NULL
                    error:NULL];
    if (!frame)
      return NULL;
    NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithCGImage:frame];
    CGImageRelease(frame);
    NSData *data = [image representationUsingType:NSBitmapImageFileTypeJPEG
                                       properties:@{
                                         NSImageCompressionFactor : @0.75
                                       }];
    if (!data.length)
      return NULL;
    unsigned char *out = malloc(data.length);
    if (out) {
      memcpy(out, data.bytes, data.length);
      *length = data.length;
    }
    return out;
  }
}
void grove_video_free(unsigned char *p) { free(p); }

@interface GroveVideoPlayer : NSWindowController <NSWindowDelegate>
@property NSArray<NSString *> *paths;
@property NSInteger index;
@property AVPlayerView *viewer;
@property NSTextField *message;
@property NSButton *previous;
@property NSButton *next;
@end
static GroveVideoPlayer *currentPlayer;
@implementation GroveVideoPlayer
- (void)loadClip {
  [self.viewer.player pause];
  NSURL *url = [NSURL fileURLWithPath:self.paths[self.index]];
  AVURLAsset *asset = localAsset(url);
  self.window.title = url.lastPathComponent;
  self.previous.enabled = self.index > 0;
  self.next.enabled = self.index + 1 < (NSInteger)self.paths.count;
  if (!asset.playable || ![asset tracksWithMediaType:AVMediaTypeVideo].count) {
    self.viewer.player = nil;
    self.message.stringValue = @"当前系统无法播放此录像，可在 Finder 中查看。";
    return;
  }
  self.message.stringValue =
      [NSString stringWithFormat:@"%ld / %lu", (long)self.index + 1,
                                 (unsigned long)self.paths.count];
  self.viewer.player =
      [AVPlayer playerWithPlayerItem:[AVPlayerItem playerItemWithAsset:asset]];
  [self.viewer.player play];
}
- (void)previousClip:(id)sender {
  if (self.index > 0) {
    self.index--;
    [self loadClip];
  }
}
- (void)nextClip:(id)sender {
  if (self.index + 1 < (NSInteger)self.paths.count) {
    self.index++;
    [self loadClip];
  }
}
- (void)reveal:(id)sender {
  [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[
    [NSURL fileURLWithPath:self.paths[self.index]]
  ]];
}
- (void)windowWillClose:(NSNotification *)notification {
  [self.viewer.player pause];
  self.viewer.player = nil;
  if (currentPlayer == self)
    currentPlayer = nil;
}
@end
void grove_video_close(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [currentPlayer close];
  });
}
void grove_video_player(const char *json, size_t index) {
  NSData *data = [[NSString stringWithUTF8String:json]
      dataUsingEncoding:NSUTF8StringEncoding];
  NSArray *paths = [NSJSONSerialization JSONObjectWithData:data
                                                   options:0
                                                     error:nil];
  dispatch_async(dispatch_get_main_queue(), ^{
    [currentPlayer close];
    NSWindow *w =
        [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 860, 560)
                                    styleMask:NSWindowStyleMaskTitled |
                                              NSWindowStyleMaskClosable |
                                              NSWindowStyleMaskResizable |
                                              NSWindowStyleMaskMiniaturizable
                                      backing:NSBackingStoreBuffered
                                        defer:NO];
    GroveVideoPlayer *p = [[GroveVideoPlayer alloc] initWithWindow:w];
    currentPlayer = p;
    w.delegate = p;
    w.releasedWhenClosed = NO;
    w.minSize = NSMakeSize(520, 320);
    p.paths = paths;
    p.index = index;
    p.viewer = [AVPlayerView new];
    p.viewer.controlsStyle = AVPlayerViewControlsStyleFloating;
    p.previous = [NSButton buttonWithTitle:@"上一段"
                                    target:p
                                    action:@selector(previousClip:)];
    p.next = [NSButton buttonWithTitle:@"下一段"
                                target:p
                                action:@selector(nextClip:)];
    p.message = [NSTextField labelWithString:@""];
    NSButton *finder = [NSButton buttonWithTitle:@"在 Finder 中显示"
                                          target:p
                                          action:@selector(reveal:)];
    NSStackView *bar = [NSStackView
        stackViewWithViews:@[ p.previous, p.next, p.message, finder ]];
    NSView *content = w.contentView;
    for (NSView *view in @[ p.viewer, bar ]) {
      view.translatesAutoresizingMaskIntoConstraints = NO;
      [content addSubview:view];
    }
    [NSLayoutConstraint activateConstraints:@[
      [p.viewer.topAnchor constraintEqualToAnchor:content.topAnchor],
      [p.viewer.leadingAnchor constraintEqualToAnchor:content.leadingAnchor],
      [p.viewer.trailingAnchor constraintEqualToAnchor:content.trailingAnchor],
      [p.viewer.bottomAnchor constraintEqualToAnchor:bar.topAnchor constant:-8],
      [bar.centerXAnchor constraintEqualToAnchor:content.centerXAnchor],
      [bar.bottomAnchor constraintEqualToAnchor:content.bottomAnchor
                                       constant:-8]
    ]];
    [p loadClip];
    [w center];
    [p showWindow:nil];
    [w makeKeyAndOrderFront:nil];
  });
}
