import SwiftUI

extension Ghostty {
    struct SurfaceAgentIndicatorOverlay: View {
        @ObservedObject var model: AgentIndicatorModel
        @ObservedObject var surfaceView: SurfaceView

        private static let hoverBandHeight: CGFloat = 18

        private var hovering: Bool {
            guard let point = surfaceView.mouseLocationInSurface else { return false }
            let bounds = surfaceView.bounds
            guard !bounds.isEmpty else { return false }
            let band = min(bounds.height, Self.hoverBandHeight)
            return CGRect(x: bounds.minX, y: bounds.maxY - band, width: bounds.width, height: band)
                .contains(point)
        }

        var body: some View {
            if let indicator = model.shown {
                VStack(alignment: .trailing, spacing: 4) {
                    AgentIndicatorBar(indicator: indicator)
                    if hovering {
                        AgentIndicatorDetails(lines: model.details)
                            .padding(.trailing, 8)
                            .transition(.opacity)
                    }
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .allowsHitTesting(false)
                .transition(.opacity)
            }
        }
    }

    struct SurfaceProgressReportOverlay: View {
        @ObservedObject var model: AgentIndicatorModel
        @ObservedObject var surfaceView: SurfaceView

        var body: some View {
            if model.shown == nil, let progressReport = surfaceView.progressReport, progressReport.state != .remove {
                VStack(spacing: 0) {
                    SurfaceProgressBar(report: progressReport)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .allowsHitTesting(false)
                .transition(.opacity)
            }
        }
    }
}

struct AgentIndicatorBar: View {
    let indicator: AgentIndicator

    private var color: Color {
        switch indicator.tint {
        case .blue: return Color(nsColor: .systemBlue)
        case .purple: return Color(nsColor: .systemPurple)
        case .yellow: return Color(nsColor: .systemYellow)
        case .gray: return Color(nsColor: .systemGray)
        case .green: return Color(nsColor: .systemGreen)
        case .red: return Color(nsColor: .systemRed)
        }
    }

    var body: some View {
        Group {
            switch indicator.motion {
            case .bounce:
                BouncingProgressBar(color: color)
            case .steady:
                Rectangle().fill(color)
            }
        }
        .frame(height: 2)
        .frame(maxWidth: .infinity)
        .clipped()
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Agent state")
        .accessibilityValue(indicator.phase.rawValue)
    }
}

struct AgentIndicatorDetails: View {
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.system(size: 11))
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: 420, alignment: .leading)
        .background(.regularMaterial)
        .cornerRadius(6)
        .shadow(radius: 2)
    }
}
