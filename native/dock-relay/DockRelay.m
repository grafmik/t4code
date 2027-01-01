// Dock tile plug-in: the Dock loads it for the app that contains it, even while that app is closed.
// It draws nothing itself. Dockanim (github.com/grafmik/dockanim) animates the icon and sends its
// frames here, because macOS lets nobody else paint the tile of an app that is not running.
#import <Cocoa/Cocoa.h>

static const SInt32 kMaxSide = 1024;
static const size_t kBytesPerPixel = 8;

@interface DockRelayView : NSView {
@public
    CGImageRef image;
}
@end

@implementation DockRelayView
- (void)drawRect:(NSRect)dirtyRect {
    CGContextDrawImage(NSGraphicsContext.currentContext.CGContext, NSRectToCGRect(self.bounds), image);
}
- (void)dealloc {
    CGImageRelease(image);
}
@end

@interface DockRelay : NSObject <NSDockTilePlugIn>
@end

@implementation DockRelay {
    NSDockTile *_tile;
    CFMessagePortRef _port;
}

static CFDataRef receive(CFMessagePortRef port, SInt32 side, CFDataRef pixels, void *info) {
    [(__bridge DockRelay *)info show:pixels side:side];
    return NULL;
}

// Called with nil when the app leaves the Dock.
- (void)setDockTile:(NSDockTile *)dockTile {
    _tile = dockTile;
    if (!dockTile) {
        if (_port) {
            CFMessagePortInvalidate(_port);
            CFRelease(_port);
            _port = NULL;
        }
        return;
    }
    if (_port) return;
    // <app>/Contents/PlugIns/DockRelay.docktileplugin
    NSURL *app = [[NSBundle bundleForClass:self.class].bundleURL URLByAppendingPathComponent:@"../../.."];
    NSString *identifier = [NSBundle bundleWithURL:app.standardizedURL].bundleIdentifier;
    if (!identifier) return;
    CFMessagePortContext context = {.info = (__bridge void *)self};
    NSString *name = [@"org.9mp.dockanim.relay." stringByAppendingString:identifier];
    _port = CFMessagePortCreateLocal(NULL, (__bridge CFStringRef)name, receive, &context, NULL);
    if (!_port) return;
    CFRunLoopSourceRef source = CFMessagePortCreateRunLoopSource(NULL, _port, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
    CFRelease(source);
}

// A frame is `side` x `side` premultiplied half-float RGBA in extended Display P3; side 0 restores the app's own icon.
- (void)show:(CFDataRef)pixels side:(SInt32)side {
    DockRelayView *view = nil;
    if (side > 0 && side <= kMaxSide && pixels &&
        CFDataGetLength(pixels) == (CFIndex)((size_t)side * (size_t)side * kBytesPerPixel)) {
        // The message's bytes are freed when this callback returns, and the view may be redrawn later.
        CFDataRef copy = CFDataCreate(NULL, CFDataGetBytePtr(pixels), CFDataGetLength(pixels));
        CGDataProviderRef provider = CGDataProviderCreateWithCFData(copy);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceExtendedDisplayP3);
        CGBitmapInfo format = (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapFloatComponents | kCGBitmapByteOrder16Little;
        view = [[DockRelayView alloc] initWithFrame:NSMakeRect(0, 0, _tile.size.width, _tile.size.height)];
        view->image = CGImageCreate(side, side, 16, 64, side * kBytesPerPixel, space, format, provider, NULL, true, kCGRenderingIntentDefault);
        CGColorSpaceRelease(space);
        CGDataProviderRelease(provider);
        CFRelease(copy);
    }
    _tile.contentView = view;
    [_tile display];
}
@end
