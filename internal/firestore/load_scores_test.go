package firestore

import (
	"context"
	"fmt"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"cloud.google.com/go/firestore"
	pb "cloud.google.com/go/firestore/apiv1/firestorepb"
	"github.com/yuki9431/catalyzer/internal/model"
	"google.golang.org/api/option"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// fakeQueryServer は試合を n 件返したあと、err で終える。broken 番目(1始まり)の試合は型を壊す
type fakeQueryServer struct {
	pb.UnimplementedFirestoreServer
	n, broken int
	err       error
	query     atomic.Pointer[pb.StructuredQuery]
}

var fakeStart = time.Date(2026, 12, 30, 21, 0, 0, 0, time.UTC)

func (s *fakeQueryServer) RunQuery(req *pb.RunQueryRequest, stream pb.Firestore_RunQueryServer) error {
	s.query.Store(req.GetStructuredQuery())
	str := func(v string) *pb.Value { return &pb.Value{ValueType: &pb.Value_StringValue{StringValue: v}} }
	num := func(v int) *pb.Value {
		return &pb.Value{ValueType: &pb.Value_IntegerValue{IntegerValue: int64(v)}}
	}
	obj := func(f map[string]*pb.Value) *pb.Value {
		return &pb.Value{ValueType: &pb.Value_MapValue{MapValue: &pb.MapValue{Fields: f}}}
	}
	list := func(v ...*pb.Value) *pb.Value {
		return &pb.Value{ValueType: &pb.Value_ArrayValue{ArrayValue: &pb.ArrayValue{Values: v}}}
	}
	for i := range s.n {
		at := timestamppb.New(fakeStart.Add(time.Duration(i) * time.Minute))
		players := make([]*pb.Value, 4)
		for p := range players {
			players[p] = obj(map[string]*pb.Value{
				"player_no": num(p + 1),
				"name":      str(fmt.Sprintf("m%d-p%d", i, p+1)),
				"actions":   list(obj(map[string]*pb.Value{"action": str("ex_f_using")})),
			})
		}
		playersField := list(players...)
		if i+1 == s.broken {
			playersField = str("壊れた値")
		}
		err := stream.Send(&pb.RunQueryResponse{ReadTime: at, Document: &pb.Document{
			Name:       fmt.Sprintf("projects/p/databases/(default)/documents/users/u/matches/%d", i),
			CreateTime: at, UpdateTime: at,
			Fields: map[string]*pb.Value{
				"datetime": {ValueType: &pb.Value_TimestampValue{TimestampValue: at}},
				"match_id": str(fmt.Sprintf("m%d", i)),
				"players":  playersField,
			},
		}})
		if err != nil {
			return err
		}
	}
	return s.err
}

// useFakeFirestore はパッケージのクライアントを偽サーバーにつなぐ
func useFakeFirestore(t *testing.T, srv *fakeQueryServer) {
	t.Helper()
	// 設定されていると SDK がこちらを優先し、偽サーバーにつながらない
	t.Setenv("FIRESTORE_EMULATOR_HOST", "")
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	g := grpc.NewServer()
	pb.RegisterFirestoreServer(g, srv)
	go func() { _ = g.Serve(lis) }()
	t.Cleanup(g.Stop)

	c, err := firestore.NewClient(context.Background(), "p",
		option.WithEndpoint(lis.Addr().String()),
		option.WithoutAuthentication(),
		option.WithGRPCDialOption(grpc.WithTransportCredentials(insecure.NewCredentials())))
	if err != nil {
		t.Fatal(err)
	}
	clientMu.Lock()
	orig := client
	client = c
	clientMu.Unlock()
	t.Cleanup(func() {
		clientMu.Lock()
		client = orig
		clientMu.Unlock()
		_ = c.Close()
	})
}

func TestLoadScores(t *testing.T) {
	loads := map[string]func() (model.DatedScores, error){
		"LoadScores":      func() (model.DatedScores, error) { return LoadScores("u") },
		"LoadScoresAfter": func() (model.DatedScores, error) { return LoadScoresAfter("u", fakeStart.Add(-time.Hour)) },
	}
	for name, load := range loads {
		t.Run(name, func(t *testing.T) {
			useFakeFirestore(t, &fakeQueryServer{n: 3})
			scores, err := load()
			if err != nil || len(scores) != 12 {
				t.Fatalf("3試合×4人を返す: n=%d err=%v", len(scores), err)
			}
			if first, last := scores[0].PlayerScore.Name, scores[11].PlayerScore.Name; first != "m0-p1" || last != "m2-p4" {
				t.Errorf("届いた順に並べる: first=%q last=%q", first, last)
			}
			if scores[0].MatchTimeline == nil || scores[1].MatchTimeline != nil {
				t.Error("試合経過は1人目だけが持つ")
			}
		})
		t.Run(name+"/0件", func(t *testing.T) {
			useFakeFirestore(t, &fakeQueryServer{})
			if scores, err := load(); err != nil || len(scores) != 0 {
				t.Errorf("0件はエラーにしない: n=%d err=%v", len(scores), err)
			}
		})
		t.Run(name+"/壊れた試合", func(t *testing.T) {
			useFakeFirestore(t, &fakeQueryServer{n: 3, broken: 2})
			scores, err := load()
			if err != nil || len(scores) != 8 || scores[4].PlayerScore.Name != "m2-p1" {
				t.Errorf("読めない1試合だけを飛ばす: n=%d err=%v", len(scores), err)
			}
		})
		t.Run(name+"/途中で失敗", func(t *testing.T) {
			useFakeFirestore(t, &fakeQueryServer{n: 2, err: status.Error(codes.PermissionDenied, "stop")})
			if scores, err := load(); err == nil || scores != nil {
				t.Errorf("途中までの試合を全件として返した: n=%d err=%v", len(scores), err)
			}
		})
	}
}

func TestLoadScoresQuery(t *testing.T) {
	after := fakeStart.Add(-time.Hour)
	srv := &fakeQueryServer{}
	useFakeFirestore(t, srv)

	if _, err := LoadScores("u"); err != nil {
		t.Fatal(err)
	}
	if q := srv.query.Load(); q.GetWhere() != nil || !ascByDatetime(q) {
		t.Errorf("全件を古い順に読む: %v", q)
	}

	if _, err := LoadScoresAfter("u", after); err != nil {
		t.Fatal(err)
	}
	q := srv.query.Load()
	f := q.GetWhere().GetFieldFilter()
	if f.GetField().GetFieldPath() != "datetime" || f.GetOp() != pb.StructuredQuery_FieldFilter_GREATER_THAN ||
		!f.GetValue().GetTimestampValue().AsTime().Equal(after) || !ascByDatetime(q) {
		t.Errorf("after より後だけを古い順に読む: %v", q)
	}
}

func ascByDatetime(q *pb.StructuredQuery) bool {
	o := q.GetOrderBy()
	return len(o) > 0 && o[0].GetField().GetFieldPath() == "datetime" && o[0].GetDirection() == pb.StructuredQuery_ASCENDING
}
