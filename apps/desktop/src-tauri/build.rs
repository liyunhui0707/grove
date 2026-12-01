fn main() {
    println!("cargo:rerun-if-env-changed=MOMENT_GROVE_BUILD_ID");
    println!("cargo:rerun-if-env-changed=MOMENT_GROVE_CHANNEL");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let source = "src/imaging/live_pair.m";
        println!("cargo:rerun-if-changed={source}");
        cc::Build::new()
            .file(source)
            .file("src/imaging/demo_video.m")
            .file("src/imaging/video.m")
            .file("src/imaging/video_watermark.m")
            .flag("-fobjc-arc")
            .compile("grove_live_pair");
        for framework in ["AVFoundation", "AVKit", "AppKit", "CoreMedia", "CoreImage"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rerun-if-changed=src/imaging/video.m");
        println!("cargo:rerun-if-changed=src/imaging/demo_video.m");
        println!("cargo:rerun-if-changed=src/imaging/video_watermark.m");
    }
    tauri_build::build()
}
